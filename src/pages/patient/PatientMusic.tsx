import React, { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../store/AppContext';
import { Song } from '../../types';
import { audioManager, useAudioState } from '../../services/audioManager';
import { memoryService } from '../../services';
import { SafeImage } from '../../components/common/SafeImage';
import {
  ArrowLeft,
  Play,
  Pause,
  Disc,
  Volume2,
  VolumeX,
  SkipForward,
  SkipBack,
  Shuffle,
  Repeat,
  Repeat1,
  AlertCircle,
  X
} from 'lucide-react';

const formatTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
};

const ctrlBtn =
  'w-14 h-14 rounded-2xl bg-white border border-warm-sand hover:bg-warm-peach text-ink-primary flex items-center justify-center shadow-soft active:scale-95 transition-all focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/40';

export const PatientMusic: React.FC = () => {
  const navigate = useNavigate();
  const { songs, memories } = useApp();
  const audio = useAudioState();

  const currentSong: Song | undefined = songs.find((s) => s.id === audio.currentId) || songs[0];
  const isPlaying = audio.owner === 'player' && audio.isPlaying;
  const duration = audio.duration || 0;

  // Show a related VERIFIED memory photo, matched by the song's keyword hint.
  const relatedMemory = useMemo(() => {
    if (!currentSong) return null;
    const verified = memoryService.getVerifiedMemories(memories);
    if (currentSong.relatedMemoryId) {
      const byId = verified.find((m) => m.id === currentSong.relatedMemoryId);
      if (byId) return byId;
    }
    const hint = currentSong.memoryHint?.toLowerCase();
    if (!hint) return null;
    return (
      verified.find(
        (m) => m.title.toLowerCase().includes(hint) || m.tags.some((t) => t.toLowerCase().includes(hint))
      ) || null
    );
  }, [currentSong, memories]);

  const playOrToggle = (song: Song) => {
    if (currentSong?.id === song.id && isPlaying) audioManager.pause();
    else void audioManager.playTrack(song);
  };

  if (!currentSong) {
    return <p className="text-center text-ink-secondary py-12">No songs are available yet.</p>;
  }

  const RepeatIcon = audio.repeat === 'one' ? Repeat1 : Repeat;
  const repeatLabel =
    audio.repeat === 'one' ? 'Repeating this song' : audio.repeat === 'all' ? 'Repeating all songs' : 'Repeat is off';

  return (
    <div className="flex flex-col gap-6 max-w-5xl mx-auto w-full animate-fadeIn pb-8">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-4">
        <button
          onClick={() => navigate('/patient')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-warm-sand hover:border-primary shadow-soft text-ink-primary font-semibold transition-all hover:scale-105 active:scale-95"
        >
          <ArrowLeft className="w-5 h-5 text-primary" />
          <span>Back to Home</span>
        </button>
        <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink-primary">My Favorite Melodies</h1>
      </div>

      {/* Friendly error (e.g. browser blocked autoplay, file failed to load) */}
      {audio.error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 text-base font-medium"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 shrink-0" />
            {audio.error}
          </span>
          <button onClick={() => audioManager.clearError()} aria-label="Dismiss message" className="p-2 rounded-xl hover:bg-amber-100">
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Main Player Card */}
      <div className="bg-gradient-to-br from-[#FFFDF9] via-[#FFF8F0] to-[#F5ECE1] rounded-3xl border-3 border-warm-sand shadow-soft-lg p-6 sm:p-8 flex flex-col md:flex-row gap-8 items-center">
        {/* Turntable */}
        <div className="relative flex items-center justify-center shrink-0">
          <div className="w-64 h-64 sm:w-72 sm:h-72 rounded-3xl bg-[#EFE6DC] shadow-inner p-4 flex items-center justify-center border-2 border-warm-sand">
            <div
              className={`w-56 h-56 sm:w-64 sm:h-64 rounded-full bg-gradient-to-br from-[#1A1816] via-[#2E2925] to-[#121110] shadow-2xl flex items-center justify-center relative border-4 border-[#3D3732] ${
                isPlaying ? 'motion-safe:animate-spin' : ''
              }`}
              style={{ animationDuration: '14s' }}
            >
              <div className="w-48 h-48 rounded-full border border-white/10" />
              <div className="w-40 h-40 rounded-full border border-white/10 absolute" />
              <div className="w-32 h-32 rounded-full border border-white/10 absolute" />
              <div
                className={`w-24 h-24 rounded-full bg-gradient-to-tr ${currentSong.coverGradient} p-2 flex flex-col items-center justify-center text-center shadow-md absolute text-ink-primary`}
              >
                <span className="text-[10px] font-bold tracking-tight uppercase line-clamp-1">{currentSong.era}</span>
                <span className="text-xs font-serif font-bold leading-tight line-clamp-2">{currentSong.title}</span>
                <div className="w-3 h-3 rounded-full bg-white mt-1" />
              </div>
            </div>
            <div
              className={`absolute top-2 right-4 w-12 h-28 border-r-4 border-t-4 border-[#786F66] rounded-tr-2xl transform origin-top-right transition-transform duration-700 pointer-events-none ${
                isPlaying ? 'rotate-12' : '-rotate-12'
              }`}
            >
              <div className="w-3 h-6 bg-[#A1887F] rounded -bottom-2 -left-1 absolute" />
            </div>
          </div>
        </div>

        {/* Info + Controls */}
        <div className="flex-1 flex flex-col justify-between w-full min-w-0">
          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-warm-peach text-primary-text font-bold text-xs uppercase tracking-wider mb-2">
              <Disc className="w-3.5 h-3.5" />
              <span>{currentSong.era}</span>
            </div>
            <h2 className="font-serif text-3xl sm:text-4xl font-bold text-ink-primary leading-tight">{currentSong.title}</h2>
            <p className="text-lg font-medium text-ink-secondary mt-1">{currentSong.artist}</p>
            <p className="text-base text-ink-secondary mt-3 italic bg-white/70 p-3 rounded-2xl border border-warm-sand">
              "{currentSong.note}"
            </p>
          </div>

          {/* Seek bar */}
          <div className="mt-6">
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={1}
              value={Math.min(audio.currentId === currentSong.id ? audio.currentTime : 0, duration || 0)}
              onChange={(e) => audioManager.seek(Number(e.target.value))}
              disabled={!duration}
              aria-label="Song position"
              aria-valuetext={`${formatTime(audio.currentTime)} of ${formatTime(duration)}`}
              className="w-full h-3 accent-[#F36B32] cursor-pointer disabled:cursor-not-allowed"
            />
            <div className="flex justify-between text-sm font-semibold text-ink-secondary mt-1">
              <span>{formatTime(audio.currentId === currentSong.id ? audio.currentTime : 0)}</span>
              <span>{duration ? formatTime(duration) : currentSong.duration}</span>
            </div>
          </div>

          {/* Transport */}
          <div className="mt-5 flex items-center justify-center gap-3 sm:gap-5">
            <button
              onClick={() => audioManager.toggleShuffle()}
              className={`${ctrlBtn} ${audio.shuffle ? 'bg-warm-peach border-primary' : ''}`}
              aria-label={audio.shuffle ? 'Shuffle is on' : 'Shuffle is off'}
              aria-pressed={audio.shuffle}
              title={audio.shuffle ? 'Shuffle on' : 'Shuffle off'}
            >
              <Shuffle className={`w-6 h-6 ${audio.shuffle ? 'text-primary' : 'text-ink-secondary'}`} />
            </button>
            <button onClick={() => void audioManager.prev()} className={ctrlBtn} aria-label="Previous song">
              <SkipBack className="w-6 h-6 text-primary" />
            </button>
            <button
              onClick={() => playOrToggle(currentSong)}
              className="w-20 h-20 rounded-3xl bg-primary hover:bg-primary-hover text-white flex items-center justify-center shadow-soft-lg active:scale-95 hover:scale-105 transition-all focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/40"
              aria-label={isPlaying ? 'Pause music' : 'Play music'}
            >
              {isPlaying ? <Pause className="w-10 h-10" /> : <Play className="w-10 h-10 ml-1 fill-white" />}
            </button>
            <button onClick={() => void audioManager.next()} className={ctrlBtn} aria-label="Next song">
              <SkipForward className="w-6 h-6 text-primary" />
            </button>
            <button
              onClick={() => audioManager.toggleRepeat()}
              className={`${ctrlBtn} ${audio.repeat !== 'off' ? 'bg-warm-peach border-primary' : ''}`}
              aria-label={repeatLabel}
              title={repeatLabel}
            >
              <RepeatIcon className={`w-6 h-6 ${audio.repeat !== 'off' ? 'text-primary' : 'text-ink-secondary'}`} />
            </button>
          </div>

          {/* Volume */}
          <div className="mt-5 flex items-center gap-3">
            <button
              onClick={() => audioManager.setVolume(audio.volume > 0 ? 0 : 0.6)}
              className="w-12 h-12 rounded-xl bg-white border border-warm-sand flex items-center justify-center hover:bg-warm-peach shrink-0"
              aria-label={audio.volume > 0 ? 'Mute' : 'Unmute'}
            >
              {audio.volume > 0 ? <Volume2 className="w-5 h-5 text-primary" /> : <VolumeX className="w-5 h-5 text-ink-secondary" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={audio.volume}
              onChange={(e) => audioManager.setVolume(Number(e.target.value))}
              aria-label="Volume"
              aria-valuetext={`${Math.round(audio.volume * 100)} percent`}
              className="flex-1 h-3 accent-[#F36B32] cursor-pointer"
            />
            <span className="text-sm font-semibold text-ink-secondary w-12 text-right">{Math.round(audio.volume * 100)}%</span>
          </div>

          {/* Connected verified memory */}
          {relatedMemory && (
            <button
              onClick={() => navigate(`/patient/memories?album=${relatedMemory.albumId}`)}
              className="mt-6 bg-white p-3.5 rounded-2xl border border-warm-sand hover:border-primary shadow-soft flex items-center justify-between text-left group transition-all"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-14 h-14 rounded-xl overflow-hidden bg-warm-cream shrink-0 shadow-sm">
                  <SafeImage src={relatedMemory.media[0]?.url} alt={relatedMemory.title} className="w-full h-full object-cover" />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-bold text-primary-text uppercase">A memory to go with it</span>
                  <span className="block font-semibold text-ink-primary text-base truncate group-hover:text-primary transition-colors">
                    {relatedMemory.title} ({relatedMemory.year})
                  </span>
                </span>
              </span>
              <span className="text-sm font-semibold text-primary shrink-0 ml-2">Open →</span>
            </button>
          )}
        </div>
      </div>

      {/* Playlist */}
      <div>
        <h3 className="font-serif text-xl sm:text-2xl font-bold text-ink-primary mb-3">All Songs</h3>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {songs.map((song) => {
            const isCurrent = currentSong.id === song.id;
            const isThisPlaying = isCurrent && isPlaying;
            return (
              <li key={song.id}>
                <button
                  onClick={() => playOrToggle(song)}
                  aria-current={isCurrent ? 'true' : undefined}
                  aria-label={`${isThisPlaying ? 'Pause' : 'Play'} ${song.title}`}
                  className={`w-full p-4 rounded-2xl flex items-center justify-between border text-left transition-all ${
                    isCurrent
                      ? 'bg-warm-peach/80 border-primary shadow-soft ring-2 ring-primary/30'
                      : 'bg-white hover:bg-warm-cream/50 border-warm-sand shadow-soft'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-12 h-12 rounded-xl flex items-center justify-center shadow-sm bg-gradient-to-br ${song.coverGradient} text-ink-primary shrink-0`}
                    >
                      {isThisPlaying ? <Volume2 className="w-6 h-6 motion-safe:animate-pulse" /> : <Disc className="w-6 h-6" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-serif font-bold text-ink-primary text-base truncate">{song.title}</span>
                      <span className="block text-sm text-ink-secondary truncate">
                        {song.era} · {song.duration}
                      </span>
                    </span>
                  </span>
                  <span
                    className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${
                      isThisPlaying ? 'bg-primary text-white' : 'bg-warm-cream text-ink-primary'
                    }`}
                  >
                    {isThisPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5 fill-current" />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 text-xs text-ink-secondary text-center">{currentSong.credit}</p>
      </div>
    </div>
  );
};

export default PatientMusic;
