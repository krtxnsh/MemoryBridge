/**
 * MemoryBridge audio manager — the ONE place that plays sound.
 *
 * Channels:
 *  - player:   the "My Favorite Melodies" music player
 *  - bed:      soft background music under storybook narration (15–25%)
 *  - ambience: page-mood sounds in the storybook (rain, river, garden breeze)
 *
 * Only one owner plays at a time: starting the storybook pauses the music
 * player, and starting the player stops the storybook audio. Browser autoplay
 * policy is respected: play() is only called from user-initiated flows and its
 * rejection is caught and surfaced as a friendly message instead of failing
 * silently.
 */
import { useSyncExternalStore } from 'react';
import type { Song } from '../types';

export type AudioOwner = 'player' | 'storybook' | null;
export type RepeatMode = 'off' | 'all' | 'one';
export type AmbienceCue = 'birds' | 'rain' | 'river' | 'piano' | 'none';

export interface AudioState {
  owner: AudioOwner;
  playlist: Song[];
  currentId: string | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  repeat: RepeatMode;
  shuffle: boolean;
  error: string | null;
  // storybook
  storyAudioOn: boolean;
  ambience: AmbienceCue;
  ducked: boolean;
}

export const BED_VOLUME = 0.2; // 15–25% under narration
export const BED_DUCKED_VOLUME = 0.07; // dips while the narrator speaks
export const AMBIENCE_VOLUME = 0.3;
export const AMBIENCE_DUCKED_VOLUME = 0.12;

const STORY_BED = '/audio/story/dreamer-bed.mp3';
const STORY_BED_ENDING = '/audio/music/gymnopedie-no-1.mp3'; // soft piano for endings
const AMBIENCE_FILES: Record<Exclude<AmbienceCue, 'none' | 'piano'>, string> = {
  birds: '/audio/ambience/garden.mp3',
  rain: '/audio/ambience/rain.mp3',
  river: '/audio/ambience/river.mp3'
};

const VOLUME_KEY = 'mb_music_volume';

function readStoredVolume(): number {
  try {
    const v = parseFloat(localStorage.getItem(VOLUME_KEY) || '');
    return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.6;
  } catch {
    return 0.6;
  }
}

function friendlyPlayError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError') return 'Tap the play button to start the music.';
  if (name === 'NotSupportedError') return 'This song could not be loaded. Please try another one.';
  if (name === 'AbortError') return '';
  return 'The music could not start. Please tap play again.';
}

class AudioManager {
  private state: AudioState = {
    owner: null,
    playlist: [],
    currentId: null,
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: typeof window === 'undefined' ? 0.6 : readStoredVolume(),
    repeat: 'all',
    shuffle: false,
    error: null,
    storyAudioOn: false,
    ambience: 'none',
    ducked: false
  };
  private listeners = new Set<() => void>();
  private player?: HTMLAudioElement;
  private bed?: HTMLAudioElement;
  private ambienceEl?: HTMLAudioElement;
  private fades = new Map<HTMLAudioElement, number>();
  private bedSrc = STORY_BED;

  // ---- store plumbing --------------------------------------------------------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;
  private set(patch: Partial<AudioState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  // ---- elements ----------------------------------------------------------------
  private getPlayer(): HTMLAudioElement {
    if (!this.player) {
      const el = new Audio();
      el.preload = 'metadata';
      el.volume = this.state.volume;
      el.addEventListener('timeupdate', () => this.set({ currentTime: el.currentTime }));
      el.addEventListener('loadedmetadata', () => this.set({ duration: el.duration || 0 }));
      el.addEventListener('play', () => this.set({ isPlaying: true, error: null }));
      el.addEventListener('pause', () => this.set({ isPlaying: false }));
      el.addEventListener('ended', () => this.handleEnded());
      el.addEventListener('error', () => {
        if (el.getAttribute('src')) this.set({ isPlaying: false, error: 'This song could not be loaded. Please try another one.' });
      });
      this.player = el;
    }
    return this.player;
  }

  private loopEl(src: string, volume: number): HTMLAudioElement {
    const el = new Audio(src);
    el.loop = true;
    el.preload = 'auto';
    el.volume = volume;
    return el;
  }

  /** Smoothly move an element's volume, optionally pausing at the end. */
  private fade(el: HTMLAudioElement, to: number, ms = 600, pauseAtEnd = false) {
    const prev = this.fades.get(el);
    if (prev) window.clearInterval(prev);
    const from = el.volume;
    const steps = Math.max(1, Math.round(ms / 40));
    let i = 0;
    const id = window.setInterval(() => {
      i += 1;
      el.volume = Math.min(1, Math.max(0, from + ((to - from) * i) / steps));
      if (i >= steps) {
        window.clearInterval(id);
        this.fades.delete(el);
        if (pauseAtEnd) el.pause();
      }
    }, 40);
    this.fades.set(el, id);
  }

  private async safePlay(el: HTMLAudioElement, report = true): Promise<boolean> {
    try {
      await el.play();
      return true;
    } catch (err) {
      const msg = friendlyPlayError(err);
      if (report && msg) this.set({ error: msg });
      return false;
    }
  }

  /** Give audio to one owner; the other stops so two things never play together. */
  private claim(owner: Exclude<AudioOwner, null>) {
    if (owner === 'storybook' && this.player && !this.player.paused) this.player.pause();
    if (owner === 'player' && this.state.storyAudioOn) this.stopStoryAudio();
    this.set({ owner });
  }

  // ---- music player ---------------------------------------------------------------
  setPlaylist(songs: Song[]) {
    this.set({ playlist: songs, currentId: this.state.currentId ?? songs[0]?.id ?? null });
  }

  current(): Song | undefined {
    return this.state.playlist.find((s) => s.id === this.state.currentId) || this.state.playlist[0];
  }

  async playTrack(song: Song) {
    if (!song.audioUrl) {
      this.set({ error: 'This song has no audio file yet.' });
      return;
    }
    this.claim('player');
    const el = this.getPlayer();
    if (this.state.currentId !== song.id || !el.getAttribute('src')) {
      el.src = song.audioUrl;
      this.set({ currentId: song.id, currentTime: 0, duration: 0, error: null });
    }
    el.volume = this.state.volume;
    await this.safePlay(el);
  }

  pause() {
    this.player?.pause();
  }

  async togglePlay() {
    const song = this.current();
    if (!song) return;
    if (this.state.isPlaying) this.pause();
    else await this.playTrack(song);
  }

  private indexOfCurrent() {
    return Math.max(0, this.state.playlist.findIndex((s) => s.id === this.state.currentId));
  }

  async next(auto = false) {
    const list = this.state.playlist;
    if (!list.length) return;
    let idx = this.indexOfCurrent();
    if (this.state.shuffle && list.length > 1) {
      let r = idx;
      while (r === idx) r = Math.floor(Math.random() * list.length);
      idx = r;
    } else if (idx === list.length - 1) {
      if (auto && this.state.repeat === 'off') {
        this.pause();
        return;
      }
      idx = 0;
    } else {
      idx += 1;
    }
    await this.playTrack(list[idx]);
  }

  async prev() {
    const list = this.state.playlist;
    if (!list.length) return;
    const el = this.player;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      return;
    }
    const idx = this.indexOfCurrent();
    await this.playTrack(list[(idx - 1 + list.length) % list.length]);
  }

  seek(seconds: number) {
    const el = this.player;
    if (!el || !Number.isFinite(seconds)) return;
    el.currentTime = Math.max(0, Math.min(seconds, el.duration || seconds));
    this.set({ currentTime: el.currentTime });
  }

  setVolume(v: number) {
    const volume = Math.max(0, Math.min(1, v));
    if (this.player) this.player.volume = volume;
    try {
      localStorage.setItem(VOLUME_KEY, String(volume));
    } catch {
      /* storage unavailable — keep in memory only */
    }
    this.set({ volume });
  }

  toggleRepeat() {
    const order: RepeatMode[] = ['all', 'one', 'off'];
    this.set({ repeat: order[(order.indexOf(this.state.repeat) + 1) % order.length] });
  }

  toggleShuffle() {
    this.set({ shuffle: !this.state.shuffle });
  }

  clearError() {
    this.set({ error: null });
  }

  private async handleEnded() {
    if (this.state.repeat === 'one' && this.player) {
      this.player.currentTime = 0;
      await this.safePlay(this.player);
      return;
    }
    await this.next(true);
  }

  // ---- storybook ----------------------------------------------------------------
  /** Call from a user tap (e.g. "Start story") so the browser allows playback. */
  async startStoryAudio(): Promise<boolean> {
    this.claim('storybook');
    this.bedSrc = STORY_BED;
    if (!this.bed) this.bed = this.loopEl(STORY_BED, 0);
    else if (!this.bed.src.endsWith(STORY_BED)) this.bed.src = STORY_BED;
    this.bed.volume = 0;
    const ok = await this.safePlay(this.bed, false);
    if (ok) this.fade(this.bed, this.state.ducked ? BED_DUCKED_VOLUME : BED_VOLUME, 1200);
    this.set({ storyAudioOn: ok });
    return ok;
  }

  pauseStoryAudio() {
    this.bed?.pause();
    this.ambienceEl?.pause();
    this.set({ storyAudioOn: false });
  }

  async resumeStoryAudio() {
    if (!this.bed) return this.startStoryAudio();
    this.claim('storybook');
    const ok = await this.safePlay(this.bed, false);
    if (this.ambienceEl && this.state.ambience !== 'none' && this.state.ambience !== 'piano') {
      await this.safePlay(this.ambienceEl, false);
    }
    this.set({ storyAudioOn: ok });
    return ok;
  }

  stopStoryAudio() {
    if (this.bed) this.fade(this.bed, 0, 500, true);
    if (this.ambienceEl) this.fade(this.ambienceEl, 0, 500, true);
    this.set({ storyAudioOn: false, ambience: 'none', ducked: false, owner: this.state.owner === 'storybook' ? null : this.state.owner });
  }

  /** Switch the page ambience with a gentle crossfade. 'piano' swaps the bed to soft piano. */
  async setAmbience(cue: AmbienceCue) {
    if (!this.state.storyAudioOn) {
      this.set({ ambience: cue });
      return;
    }
    // Bed: soft piano for endings/lullabies, the usual bed otherwise.
    const wantBed = cue === 'piano' ? STORY_BED_ENDING : STORY_BED;
    if (this.bed && this.bedSrc !== wantBed) {
      const old = this.bed;
      this.fade(old, 0, 700, true);
      const fresh = this.loopEl(wantBed, 0);
      this.bed = fresh;
      this.bedSrc = wantBed;
      if (await this.safePlay(fresh, false)) {
        this.fade(fresh, this.state.ducked ? BED_DUCKED_VOLUME : BED_VOLUME, 1200);
      }
    }

    const file = cue === 'none' || cue === 'piano' ? null : AMBIENCE_FILES[cue];
    if (this.ambienceEl && (!file || !this.ambienceEl.src.endsWith(file))) {
      this.fade(this.ambienceEl, 0, 700, true);
      this.ambienceEl = undefined;
    }
    if (file && !this.ambienceEl) {
      const el = this.loopEl(file, 0);
      this.ambienceEl = el;
      if (await this.safePlay(el, false)) {
        this.fade(el, this.state.ducked ? AMBIENCE_DUCKED_VOLUME : AMBIENCE_VOLUME, 1200);
      }
    }
    this.set({ ambience: cue });
  }

  /** Lower the music while the narrator speaks; restore afterwards. */
  duck(on: boolean) {
    if (on === this.state.ducked) return;
    if (this.bed && !this.bed.paused) this.fade(this.bed, on ? BED_DUCKED_VOLUME : BED_VOLUME, 400);
    if (this.ambienceEl && !this.ambienceEl.paused) {
      this.fade(this.ambienceEl, on ? AMBIENCE_DUCKED_VOLUME : AMBIENCE_VOLUME, 400);
    }
    this.set({ ducked: on });
  }
}

export const audioManager = new AudioManager();

/** React hook: live audio state for any component. */
export function useAudioState(): AudioState {
  return useSyncExternalStore(audioManager.subscribe, audioManager.getState, audioManager.getState);
}
