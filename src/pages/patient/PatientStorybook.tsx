import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  X,
  Music,
  VolumeX,
  RotateCcw,
  Images
} from 'lucide-react';
import { useApp } from '../../store/AppContext';
import { storyApi } from '../../api/client';
import { buildLocalStories } from '../../services/localStories';
import { speechService } from '../../services';
import { audioManager, useAudioState } from '../../services/audioManager';
import { SafeImage } from '../../components/common/SafeImage';
import type { Story, StoryPage, StorySummary } from '../../types';

const FLIP_MS = 900;
const PAUSE_BETWEEN_PAGES_MS = 1400;

const MOOD_TINT: Record<string, string> = {
  calm: 'from-[#FFFDF9] to-[#F8F1E8]',
  peaceful: 'from-[#F4FBF5] to-[#E6F4EA]',
  joyful: 'from-[#FFFBEA] to-[#FDEFD3]',
  tender: 'from-[#FBF5FF] to-[#EFE7F8]',
  rainy: 'from-[#F1F6FB] to-[#E3ECF5]',
  festive: 'from-[#FFF6EE] to-[#FDE3D0]',
  proud: 'from-[#F5F8FF] to-[#E6ECFA]',
  nostalgic: 'from-[#FBF7F1] to-[#F1E7D9]',
  warm: 'from-[#FFF6EF] to-[#FBE3D3]'
};

const AMBIENCE_LABEL: Record<string, string> = {
  birds: 'Garden breeze',
  rain: 'Gentle rain',
  river: 'Flowing river',
  piano: 'Soft piano',
  none: 'Soft music'
};

/** Rough narration length (rate 0.88 ≈ 2.2 words/second) for watchdogs and silent mode. */
const readingMs = (text: string) => Math.max(4500, (text.split(/\s+/).length / 2.2) * 1000);

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// One book page (photo + verified text)
// ---------------------------------------------------------------------------
const PageFace: React.FC<{ page: StoryPage; total: number }> = ({ page, total }) => (
  <article
    className={`absolute inset-0 rounded-[28px] bg-gradient-to-br ${MOOD_TINT[page.mood] || MOOD_TINT.calm} border-2 border-warm-sand shadow-book overflow-hidden flex flex-col md:flex-row`}
    aria-label={`Page ${page.pageNumber} of ${total}`}
  >
    {/* Book spine shading */}
    <div className="hidden md:block absolute inset-y-0 left-1/2 w-10 -translate-x-1/2 bg-gradient-to-r from-transparent via-black/10 to-transparent pointer-events-none z-10" />
    <div className="md:w-1/2 h-[42%] md:h-full p-3 md:p-6 shrink-0">
      <div className="w-full h-full rounded-2xl overflow-hidden shadow-soft-md bg-warm-cream">
        <SafeImage
          src={page.imageUrl}
          alt={page.kind === 'memory' ? `Photo for ${page.title}` : `${page.title} — storybook picture`}
          className="w-full h-full object-cover"
        />
      </div>
    </div>
    <div className="md:w-1/2 flex-1 min-h-0 flex flex-col justify-center px-5 pb-5 md:px-10 md:py-8 overflow-y-auto">
      {page.kind === 'memory' && (
        <p className="text-sm font-bold uppercase tracking-wider text-primary-text mb-2">
          {[page.year, page.location].filter(Boolean).join(' · ')}
        </p>
      )}
      <h2 className="font-serif text-2xl md:text-3xl font-bold text-ink-primary mb-3 leading-snug">{page.title}</h2>
      <p className="font-serif text-xl md:text-2xl leading-relaxed text-ink-primary">{page.text}</p>
      <p className="mt-auto pt-4 text-sm text-ink-secondary text-right">
        {page.pageNumber} / {total}
      </p>
    </div>
  </article>
);

// ---------------------------------------------------------------------------
// The storybook player
// ---------------------------------------------------------------------------
export const PatientStorybook: React.FC = () => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { activePatientId, isLoggedIn, albums, memories, people, voiceEnabled, reduceMotion, activePatient } = useApp();
  const audio = useAudioState();

  const [summaries, setSummaries] = useState<StorySummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [story, setStory] = useState<Story | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [finished, setFinished] = useState(false);
  const [flip, setFlip] = useState<{ from: number; to: number; dir: 'next' | 'prev'; go: boolean } | null>(null);

  // Narration timers (cleared whenever narration restarts) are kept apart from the
  // page-flip timer, so stopping narration can never freeze a flip halfway.
  const timers = useRef<number[]>([]);
  const flipTimer = useRef<number | null>(null);
  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  const clearFlipTimer = () => {
    if (flipTimer.current !== null) window.clearTimeout(flipTimer.current);
    flipTimer.current = null;
  };

  const noMotion = reduceMotion || prefersReducedMotion();
  const firstName: string =
    (activePatient?.fullName || people?.find((p) => p.isMainPatient)?.name || 'friend').split(' ')[0];

  // Signed-out public demo builds stories locally from the sample data.
  const localStories = useMemo(
    () => (isLoggedIn && activePatientId ? [] : buildLocalStories(albums, memories, firstName)),
    [isLoggedIn, activePatientId, albums, memories, firstName]
  );

  // ---- load the shelf ------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingList(true);
      setListError(null);
      try {
        const list = isLoggedIn && activePatientId ? await storyApi.listStories(activePatientId) : localStories;
        if (!cancelled) setSummaries(list.map(({ pages: _p, ...s }: any) => s));
      } catch (err: any) {
        if (!cancelled) setListError(err?.message || 'Could not load the storybooks.');
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn, activePatientId, localStories]);

  // ---- open a story ----------------------------------------------------------------
  const openStory = useCallback(
    async (storyId: string, fromTap: boolean) => {
      try {
        const full =
          isLoggedIn && activePatientId
            ? await storyApi.getStory(activePatientId, storyId)
            : localStories.find((s) => s.id === storyId);
        if (!full) return;
        clearTimers();
        clearFlipTimer();
        speechService.stop();
        setStory(full);
        setIndex(0);
        setFlip(null);
        setFinished(false);
        setParams({ story: storyId }, { replace: true });
        // Autoplay right away when the browser allows it (user has tapped in this tab).
        const activated = fromTap || (navigator as any).userActivation?.hasBeenActive;
        if (activated) {
          setNeedsTap(false);
          await audioManager.startStoryAudio();
          setPlaying(true);
        } else {
          setNeedsTap(true);
          setPlaying(false);
        }
      } catch (err: any) {
        setListError(err?.message || 'Could not open this story.');
      }
    },
    [isLoggedIn, activePatientId, localStories, setParams]
  );

  // Deep links: ?story=<id> or ?album=<albumId>
  useEffect(() => {
    if (story || loadingList) return;
    const storyId = params.get('story') || (params.get('album') ? `album.${params.get('album')}.1` : null);
    if (storyId && summaries.some((s) => s.id === storyId)) void openStory(storyId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingList, summaries]);

  const closeStory = useCallback(() => {
    clearTimers();
    clearFlipTimer();
    speechService.stop();
    audioManager.stopStoryAudio();
    setPlaying(false);
    setStory(null);
    setFlip(null);
    setFinished(false);
    setNeedsTap(false);
    setParams({}, { replace: true });
  }, [setParams]);

  // Stop everything when leaving the page.
  useEffect(
    () => () => {
      clearTimers();
      clearFlipTimer();
      speechService.stop();
      audioManager.stopStoryAudio();
    },
    []
  );

  const pages = story?.pages || [];
  const total = pages.length;

  // ---- page turning ----------------------------------------------------------------
  const goTo = useCallback(
    (to: number) => {
      if (!story || flip || to < 0 || to >= total || to === index) return;
      clearTimers();
      speechService.stop();
      audioManager.duck(false);
      setFinished(false);
      if (noMotion) {
        setIndex(to);
        return;
      }
      setFlip({ from: index, to, dir: to > index ? 'next' : 'prev', go: false });
      // Start the CSS transition on the next frame.
      requestAnimationFrame(() => requestAnimationFrame(() => setFlip((f) => (f ? { ...f, go: true } : f))));
      clearFlipTimer();
      flipTimer.current = window.setTimeout(() => {
        flipTimer.current = null;
        setIndex(to);
        setFlip(null);
      }, FLIP_MS + 40);
    },
    [story, flip, total, index, noMotion]
  );

  // ---- narration engine: speak the page, then flip automatically ---------------------
  useEffect(() => {
    if (!story || !playing || flip) return;
    const page = pages[index];
    if (!page) return;

    let done = false;
    void audioManager.setAmbience(page.audioCue);

    const finish = () => {
      if (done) return;
      done = true;
      audioManager.duck(false);
      timers.current.push(
        window.setTimeout(() => {
          if (index >= total - 1) {
            setPlaying(false);
            setFinished(true);
          } else {
            goTo(index + 1);
          }
        }, PAUSE_BETWEEN_PAGES_MS)
      );
    };

    // Small breath after the page lands, then read it aloud.
    const startId = window.setTimeout(() => {
      if (voiceEnabled && speechService.isSupported()) {
        audioManager.duck(true);
        speechService.speak(page.text, finish, { lang: 'en-IN' });
        // Watchdog: some browsers occasionally never fire `onend`.
        timers.current.push(window.setTimeout(finish, readingMs(page.text) * 2.5 + 4000));
      } else {
        // Voice off / unsupported: give time to read, then turn the page.
        timers.current.push(window.setTimeout(finish, readingMs(page.text)));
      }
    }, 500);
    timers.current.push(startId);

    return () => {
      done = true;
      clearTimers();
      speechService.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story, playing, flip, index]);

  // ---- controls ----------------------------------------------------------------------
  const togglePlay = async () => {
    if (playing) {
      setPlaying(false);
      speechService.stop();
      audioManager.duck(false);
      audioManager.pauseStoryAudio();
    } else {
      if (finished) {
        setFinished(false);
        setIndex(0);
      }
      setNeedsTap(false);
      await audioManager.resumeStoryAudio();
      setPlaying(true);
    }
  };

  const toggleMusic = async () => {
    if (audio.storyAudioOn) audioManager.pauseStoryAudio();
    else await audioManager.resumeStoryAudio();
  };

  // Keyboard: ← → to turn, Space to play/pause, Esc to close.
  useEffect(() => {
    if (!story) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') goTo(index + 1);
      else if (e.key === 'ArrowLeft') goTo(index - 1);
      else if (e.key === 'Escape') closeStory();
      else if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'BUTTON') {
        e.preventDefault();
        void togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // =====================================================================================
  // Shelf
  // =====================================================================================
  if (!story) {
    return (
      <div className="flex flex-col gap-6 max-w-5xl mx-auto w-full animate-fadeIn pb-8">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <button
            onClick={() => navigate('/patient')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-warm-sand hover:border-primary shadow-soft text-ink-primary font-semibold"
          >
            <ArrowLeft className="w-5 h-5 text-primary" />
            <span>Back to Home</span>
          </button>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink-primary">Your Life Storybooks</h1>
          <button
            onClick={() => navigate('/patient/memories')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-warm-sand hover:border-primary shadow-soft text-ink-primary font-semibold"
          >
            <Images className="w-5 h-5 text-primary" />
            <span>All photos</span>
          </button>
        </div>

        <p className="text-lg text-ink-secondary">
          Tap a book. It will read itself to you, turn its own pages, and play soft music.
        </p>

        {listError && (
          <p role="alert" className="px-4 py-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900">
            {listError}
          </p>
        )}

        {loadingList ? (
          <p className="text-ink-secondary text-lg py-10 text-center">Opening your bookshelf…</p>
        ) : summaries.length === 0 ? (
          <p className="text-ink-secondary text-lg py-10 text-center">
            No storybooks yet. Once your family verifies memories, they will appear here.
          </p>
        ) : (
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {summaries.map((s) => (
              <li key={s.id}>
                <button
                  onClick={() => void openStory(s.id, true)}
                  className="group w-full text-left rounded-3xl overflow-hidden bg-white border-2 border-warm-sand hover:border-primary shadow-soft hover:shadow-soft-md transition-all focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/40"
                >
                  <div className="aspect-[4/3] overflow-hidden bg-warm-cream">
                    <SafeImage
                      src={s.coverUrl}
                      alt={`Cover of ${s.title}`}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  </div>
                  <div className="p-4">
                    <h2 className="font-serif text-xl font-bold text-ink-primary group-hover:text-primary">{s.title}</h2>
                    <p className="text-sm text-ink-secondary mt-1">
                      {[s.yearRange, `${s.pageCount} pages`].filter(Boolean).join(' · ')}
                    </p>
                    <span className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-primary text-white font-semibold">
                      <Play className="w-4 h-4 fill-white" /> Read to me
                    </span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  // =====================================================================================
  // Reader
  // =====================================================================================
  const current = pages[index];
  const baseIndex = flip ? flip.to : index;
  const fromPage = flip ? pages[flip.from] : null;

  return (
    <div className="flex flex-col gap-4 max-w-5xl mx-auto w-full pb-6">
      <div className="flex items-center justify-between gap-3">
        <button
          onClick={closeStory}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-warm-sand hover:border-primary shadow-soft text-ink-primary font-semibold"
          aria-label="Close the storybook"
        >
          <X className="w-5 h-5 text-primary" />
          <span>Close book</span>
        </button>
        <h1 className="font-serif text-lg sm:text-2xl font-bold text-ink-primary text-center truncate">{story.title}</h1>
        <span className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-warm-peach text-primary-text text-sm font-semibold">
          <Music className="w-4 h-4" /> {audio.storyAudioOn ? AMBIENCE_LABEL[current?.audioCue || 'none'] : 'Music off'}
        </span>
      </div>

      {/* The book */}
      <div
        className="relative w-full h-[72vh] min-h-[460px] md:h-[62vh]"
        style={{ perspective: '2200px' }}
        aria-live="polite"
        aria-atomic="false"
      >
        {pages[baseIndex] && <PageFace page={pages[baseIndex]} total={total} />}

        {flip && fromPage && (
          <div
            className="absolute inset-0"
            style={{
              transformStyle: 'preserve-3d',
              transformOrigin: flip.dir === 'next' ? 'left center' : 'right center',
              transition: `transform ${FLIP_MS}ms cubic-bezier(0.45, 0.05, 0.25, 1)`,
              transform: flip.go ? `rotateY(${flip.dir === 'next' ? -178 : 178}deg)` : 'rotateY(0deg)',
              zIndex: 20
            }}
          >
            <div style={{ backfaceVisibility: 'hidden' }} className="absolute inset-0">
              <PageFace page={fromPage} total={total} />
            </div>
            {/* back of the turning sheet: plain paper */}
            <div
              className="absolute inset-0 rounded-[28px] bg-gradient-to-l from-[#F3EADF] to-[#FFFDF9] border-2 border-warm-sand"
              style={{ backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}
            />
          </div>
        )}

        {/* Tap-to-start (browser autoplay rules) */}
        {needsTap && (
          <button
            onClick={() => void togglePlay()}
            className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 rounded-[28px] bg-black/45 text-white"
          >
            <span className="w-24 h-24 rounded-full bg-primary flex items-center justify-center shadow-soft-lg">
              <Play className="w-12 h-12 ml-1 fill-white" />
            </span>
            <span className="font-serif text-2xl font-bold">Tap to start the story</span>
          </button>
        )}

        {/* The End */}
        {finished && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-5 rounded-[28px] bg-[#FFFDF9]/92 text-center p-6">
            <BookOpen className="w-14 h-14 text-primary" />
            <p className="font-serif text-3xl font-bold text-ink-primary">The End</p>
            <p className="text-lg text-ink-secondary max-w-md">Would you like to read it again, or choose another book?</p>
            <div className="flex flex-wrap gap-3 justify-center">
              <button
                onClick={() => void togglePlay()}
                className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-primary text-white font-bold text-lg shadow-soft"
              >
                <RotateCcw className="w-5 h-5" /> Read again
              </button>
              <button
                onClick={closeStory}
                className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-white border-2 border-warm-sand text-ink-primary font-bold text-lg"
              >
                <BookOpen className="w-5 h-5 text-primary" /> Another book
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Progress dots */}
      <div className="flex justify-center gap-1.5 flex-wrap" aria-hidden="true">
        {pages.map((p, i) => (
          <span key={p.pageNumber} className={`h-2.5 rounded-full transition-all ${i === index ? 'w-8 bg-primary' : 'w-2.5 bg-warm-sand'}`} />
        ))}
      </div>

      {/* Controls */}
      <div className="flex items-center justify-center gap-3 sm:gap-5">
        <button
          onClick={() => goTo(index - 1)}
          disabled={index === 0 || !!flip}
          className="w-16 h-16 rounded-2xl bg-white border-2 border-warm-sand hover:border-primary flex items-center justify-center shadow-soft disabled:opacity-40"
          aria-label="Previous page"
        >
          <ChevronLeft className="w-8 h-8 text-primary" />
        </button>
        <button
          onClick={() => void togglePlay()}
          className="w-20 h-20 rounded-3xl bg-primary hover:bg-primary-hover text-white flex items-center justify-center shadow-soft-lg active:scale-95"
          aria-label={playing ? 'Pause the story' : 'Play the story'}
        >
          {playing ? <Pause className="w-10 h-10" /> : <Play className="w-10 h-10 ml-1 fill-white" />}
        </button>
        <button
          onClick={() => goTo(index + 1)}
          disabled={index >= total - 1 || !!flip}
          className="w-16 h-16 rounded-2xl bg-white border-2 border-warm-sand hover:border-primary flex items-center justify-center shadow-soft disabled:opacity-40"
          aria-label="Next page"
        >
          <ChevronRight className="w-8 h-8 text-primary" />
        </button>
        <button
          onClick={() => void toggleMusic()}
          className="w-16 h-16 rounded-2xl bg-white border-2 border-warm-sand hover:border-primary flex items-center justify-center shadow-soft"
          aria-label={audio.storyAudioOn ? 'Turn background music off' : 'Turn background music on'}
          title={audio.storyAudioOn ? 'Music on' : 'Music off'}
        >
          {audio.storyAudioOn ? <Music className="w-7 h-7 text-primary" /> : <VolumeX className="w-7 h-7 text-ink-secondary" />}
        </button>
      </div>
      <p className="text-center text-sm text-ink-secondary">
        Page {index + 1} of {total}
        {!voiceEnabled && ' · Voice is off in settings, pages turn on their own'}
      </p>
      <p className="text-center text-xs text-ink-secondary">
        Background music: Kevin MacLeod (incompetech.com) · CC BY 4.0
      </p>
    </div>
  );
};

export default PatientStorybook;
