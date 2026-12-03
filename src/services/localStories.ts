/**
 * Builds paged stories in the browser for the signed-out public demo (which runs
 * on local sample data, with no backend). Mirrors backend/src/services/story.service.ts:
 * verified memories only, verbatim verified text, short pages, fact-free opening
 * and closing lines, deterministic mood + ambience.
 */
import type { Album, Memory, Story, StoryAudioCue, StoryMood, StoryPage } from '../types';

const MOOD_RULES: Array<{ pattern: RegExp; mood: StoryMood; audioCue: StoryAudioCue }> = [
  { pattern: /monsoon|rain|paper boat/, mood: 'rainy', audioCue: 'rain' },
  { pattern: /river|swim|lake|stream|waterfall|beach|sea|ocean/, mood: 'joyful', audioCue: 'river' },
  { pattern: /lullaby|jo jo|cradle|night|sleep/, mood: 'tender', audioCue: 'piano' },
  { pattern: /wedding|festival|deepavali|diwali|rakhi|celebration|marriage/, mood: 'festive', audioCue: 'none' },
  { pattern: /garden|jasmine|mallige|courtyard|flower|mango|bench|tree/, mood: 'peaceful', audioCue: 'birds' },
  { pattern: /coffee|morning|ritual|tea/, mood: 'warm', audioCue: 'birds' },
  { pattern: /badminton|sport|play|medal|dog|pet|steps/, mood: 'joyful', audioCue: 'birds' },
  { pattern: /work|engineer|prize|college|teacher|achievement|education|pen|job|project/, mood: 'proud', audioCue: 'none' }
];

function moodFor(memory: Memory): { mood: StoryMood; audioCue: StoryAudioCue } {
  const hay = [...(memory.tags || []), memory.title].join(' ').toLowerCase();
  return MOOD_RULES.find((r) => r.pattern.test(hay)) ?? { mood: 'nostalgic', audioCue: 'none' };
}

function splitIntoPages(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z"“'‘])/)
    .filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < sentences.length; i += 3) chunks.push(sentences.slice(i, i + 3).join(' '));
  if (chunks.length > 1 && !/[.!?].+[.!?]/.test(chunks[chunks.length - 1])) {
    const last = chunks.pop() as string;
    chunks[chunks.length - 1] += ` ${last}`;
  }
  return chunks;
}

export function buildLocalStories(albums: Album[], memories: Memory[], firstName: string): Story[] {
  const verified = memories.filter((m) => m.status === 'verified');
  const stories: Story[] = [];
  for (const album of albums) {
    const albumMemories = verified.filter((m) => m.albumId === album.id).sort((a, b) => a.year - b.year);
    if (albumMemories.length === 0) continue;
    const cover = album.coverUrl || albumMemories.find((m) => m.media[0]?.url)?.media[0]?.url || null;
    const pages: Omit<StoryPage, 'pageNumber'>[] = [
      {
        kind: 'opening',
        title: album.title,
        text: album.description
          ? `Let's open the story of ${album.title}, ${firstName}. ${album.description}`
          : `Let's open the story of ${album.title} together, ${firstName}.`,
        imageKeyword: album.title.toLowerCase(),
        imageUrl: cover,
        mood: 'calm',
        audioCue: 'none',
        memoryId: null,
        year: null,
        location: null
      }
    ];
    for (const m of albumMemories.slice(0, 8)) {
      const { mood, audioCue } = moodFor(m);
      for (const chunk of splitIntoPages(m.story || '')) {
        pages.push({
          kind: 'memory',
          title: m.title,
          text: chunk,
          imageKeyword: (m.tags || []).slice(0, 3).join(' ').toLowerCase(),
          imageUrl: m.media[0]?.url || cover,
          mood,
          audioCue,
          memoryId: m.id,
          year: m.year,
          location: m.location
        });
      }
    }
    pages.push({
      kind: 'closing',
      title: album.title,
      text: `These memories are kept safe in your family storybook, ${firstName}. You are deeply loved, and we can visit them again whenever you like.`,
      imageKeyword: 'family love warm sunset',
      imageUrl: cover,
      mood: 'warm',
      audioCue: 'piano',
      memoryId: null,
      year: null,
      location: null
    });
    stories.push({
      id: `album.${album.id}.1`,
      source: 'album',
      title: album.title,
      description: album.description,
      coverUrl: cover,
      yearRange: album.yearRange,
      pageCount: pages.length,
      pages: pages.map((p, i) => ({ ...p, pageNumber: i + 1 }))
    });
  }
  return stories;
}
