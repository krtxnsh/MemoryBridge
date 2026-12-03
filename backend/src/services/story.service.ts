import { MediaType, VerificationStatus } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { resolveMediaUrl } from '../utils/media-url.js';
import { AppError } from '../middleware/errorHandler.js';

/**
 * Paged storybooks for the patient app.
 *
 * Safety (core design rules):
 *  - Built ONLY from VERIFIED, non-deleted memories (rule 2). Pending and rejected
 *    memories never appear on a page.
 *  - No LLM and no generated facts (rule 4). Page text is the family-verified
 *    memory story, split into short pages, plus a fixed opening line (built from the
 *    family-curated album/storybook description) and a fixed, fact-free comforting
 *    closing line.
 *  - Verified wording is never rewritten here: editing a verified memory must send
 *    it back to PENDING (rule 6), so presentation stays a separate layer.
 */

export type StoryMood =
  | 'calm'
  | 'peaceful'
  | 'joyful'
  | 'tender'
  | 'rainy'
  | 'festive'
  | 'proud'
  | 'nostalgic'
  | 'warm';

export type AudioCue = 'birds' | 'rain' | 'river' | 'piano' | 'none';

export interface StoryPage {
  pageNumber: number;
  text: string;
  imageKeyword: string;
  imageUrl: string | null;
  mood: StoryMood;
  audioCue: AudioCue;
  /** The verified memory this page comes from (null for opening/closing pages). */
  memoryId: string | null;
  title: string;
  year: number | null;
  location: string | null;
  kind: 'opening' | 'memory' | 'closing';
}

export interface StorySummary {
  id: string;
  source: 'album' | 'storybook';
  title: string;
  description: string | null;
  coverUrl: string | null;
  yearRange: string | null;
  pageCount: number;
}

export interface Story extends StorySummary {
  pages: StoryPage[];
}

/** At most this many memory pages per story; longer collections become "Part 2", ... */
export const MAX_MEMORY_PAGES = 8;
/** Max sentences on one page (keeps pages to 2–4 short lines). */
const MAX_SENTENCES_PER_PAGE = 3;

type StoryMemory = {
  id: string;
  title: string;
  description: string | null;
  story: string | null;
  tags: string[];
  eventType: string | null;
  approximateYear: number | null;
  location: string | null;
  eventDate: Date | null;
  media: { storagePath: string }[];
};

const MOOD_RULES: Array<{ pattern: RegExp; mood: StoryMood; audioCue: AudioCue }> = [
  { pattern: /monsoon|rain|paper boat/, mood: 'rainy', audioCue: 'rain' },
  { pattern: /river|swim|lake|stream|waterfall/, mood: 'joyful', audioCue: 'river' },
  { pattern: /lullaby|jo jo|cradle|night|sleep/, mood: 'tender', audioCue: 'piano' },
  { pattern: /wedding|festival|deepavali|diwali|rakhi|celebration|marriage/, mood: 'festive', audioCue: 'none' },
  { pattern: /garden|jasmine|mallige|courtyard|flower|mango|bench|tree/, mood: 'peaceful', audioCue: 'birds' },
  { pattern: /coffee|morning|ritual|tea/, mood: 'warm', audioCue: 'birds' },
  { pattern: /badminton|sport|play|medal|dog|pet|steps/, mood: 'joyful', audioCue: 'birds' },
  { pattern: /work|engineer|prize|college|teacher|achievement|education|pen|job|project/, mood: 'proud', audioCue: 'none' }
];

/** Deterministic mood + ambience from the memory's own tags/type/title. */
export function moodFor(memory: { tags?: string[] | null; eventType?: string | null; title?: string | null }): {
  mood: StoryMood;
  audioCue: AudioCue;
} {
  const haystack = [...(memory.tags || []), memory.eventType || '', memory.title || ''].join(' ').toLowerCase();
  const rule = MOOD_RULES.find((r) => r.pattern.test(haystack));
  return rule ? { mood: rule.mood, audioCue: rule.audioCue } : { mood: 'nostalgic', audioCue: 'none' };
}

/** A short photo-search keyword for the page ("filter coffee mother morning thirthahalli"). */
export function imageKeywordFor(memory: { tags?: string[] | null; location?: string | null; title?: string | null }): string {
  const city = (memory.location || '').split(',')[0]?.trim();
  const words = [...(memory.tags || []).slice(0, 3), city]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .split(/\s+/);
  const unique = Array.from(new Set(words.filter(Boolean)));
  return unique.join(' ') || (memory.title || '').toLowerCase();
}

/** Split verified text into pages of at most MAX_SENTENCES_PER_PAGE sentences. */
export function splitIntoPages(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z"“'‘])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return [];
  const chunks: string[] = [];
  for (let i = 0; i < sentences.length; i += MAX_SENTENCES_PER_PAGE) {
    chunks.push(sentences.slice(i, i + MAX_SENTENCES_PER_PAGE).join(' '));
  }
  // Avoid a lonely one-sentence last page: fold it into the previous page.
  if (chunks.length > 1 && !/[.!?].+[.!?]/.test(chunks[chunks.length - 1])) {
    const last = chunks.pop() as string;
    chunks[chunks.length - 1] = `${chunks[chunks.length - 1]} ${last}`;
  }
  return chunks;
}

async function firstPhoto(memory: StoryMemory): Promise<string | null> {
  const media = memory.media[0];
  return media ? resolveMediaUrl(media.storagePath) : null;
}

const memorySelect = {
  id: true,
  title: true,
  description: true,
  story: true,
  tags: true,
  eventType: true,
  approximateYear: true,
  location: true,
  eventDate: true,
  media: {
    where: { deletedAt: null, mediaType: MediaType.IMAGE },
    orderBy: { createdAt: 'asc' as const },
    select: { storagePath: true }
  }
};

async function buildPages(
  memories: StoryMemory[],
  frame: { title: string; description: string | null; coverUrl: string | null; firstName: string }
): Promise<StoryPage[]> {
  const pages: Omit<StoryPage, 'pageNumber'>[] = [];
  const photos = await Promise.all(memories.map(firstPhoto));
  const coverUrl = frame.coverUrl || photos.find(Boolean) || null;

  // Opening: a fixed invitation + the family-curated description (no new facts).
  pages.push({
    kind: 'opening',
    title: frame.title,
    text: frame.description
      ? `Let's open the story of ${frame.title}, ${frame.firstName}. ${frame.description}`
      : `Let's open the story of ${frame.title} together, ${frame.firstName}.`,
    imageKeyword: frame.title.toLowerCase(),
    imageUrl: coverUrl,
    mood: 'calm',
    audioCue: 'none',
    memoryId: null,
    year: null,
    location: null
  });

  memories.forEach((memory, index) => {
    const verifiedText = (memory.story || memory.description || '').trim();
    if (!verifiedText) return;
    const { mood, audioCue } = moodFor(memory);
    for (const chunk of splitIntoPages(verifiedText)) {
      pages.push({
        kind: 'memory',
        title: memory.title,
        text: chunk,
        imageKeyword: imageKeywordFor(memory),
        imageUrl: photos[index] || coverUrl,
        mood,
        audioCue,
        memoryId: memory.id,
        year: memory.approximateYear ?? (memory.eventDate ? memory.eventDate.getFullYear() : null),
        location: memory.location
      });
    }
  });

  // Closing: comforting and fact-free — it states no person, place, date or event.
  pages.push({
    kind: 'closing',
    title: frame.title,
    text: `These memories are kept safe in your family storybook, ${frame.firstName}. You are deeply loved, and we can visit them again whenever you like.`,
    imageKeyword: 'family love warm sunset',
    imageUrl: photos.filter(Boolean).pop() || coverUrl,
    mood: 'warm',
    audioCue: 'piano',
    memoryId: null,
    year: null,
    location: null
  });

  return pages.map((p, i) => ({ ...p, pageNumber: i + 1 }));
}

/** Count pages a set of memories will produce (memory pages only). */
function memoryPageCount(memories: StoryMemory[]): number {
  return memories.reduce((n, m) => n + splitIntoPages((m.story || m.description || '').trim()).length, 0);
}

/** Split long collections into parts of at most MAX_MEMORY_PAGES memory pages. */
function partition(memories: StoryMemory[]): StoryMemory[][] {
  const parts: StoryMemory[][] = [];
  let current: StoryMemory[] = [];
  for (const memory of memories) {
    const next = [...current, memory];
    if (current.length > 0 && memoryPageCount(next) > MAX_MEMORY_PAGES) {
      parts.push(current);
      current = [memory];
    } else {
      current = next;
    }
  }
  if (current.length) parts.push(current);
  return parts;
}

const chronological = (a: StoryMemory, b: StoryMemory) => {
  const ay = a.eventDate ? a.eventDate.getTime() : (a.approximateYear ?? 0) * 3.15e10;
  const by = b.eventDate ? b.eventDate.getTime() : (b.approximateYear ?? 0) * 3.15e10;
  return ay - by;
};

class StoryService {
  private async patientFirstName(patientId: string): Promise<string> {
    const patient = await prisma.patientProfile.findFirst({
      where: { id: patientId, deletedAt: null },
      select: { fullName: true }
    });
    if (!patient) throw new AppError('PATIENT_NOT_FOUND', 'Patient resource not found.', 404);
    return patient.fullName.split(' ')[0] || patient.fullName;
  }

  /** All stories for a patient (albums + caregiver storybooks), verified memories only. */
  async listStories(patientId: string): Promise<Story[]> {
    const firstName = await this.patientFirstName(patientId);
    const verified = { deletedAt: null, verificationStatus: VerificationStatus.VERIFIED };

    const [albums, storybooks] = await Promise.all([
      prisma.album.findMany({
        where: { patientId },
        orderBy: { createdAt: 'asc' },
        include: { memories: { where: verified, select: memorySelect } }
      }),
      prisma.storybook.findMany({
        where: { patientId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        include: {
          memories: {
            orderBy: { sequenceOrder: 'asc' },
            include: { memory: { select: { ...memorySelect, verificationStatus: true, deletedAt: true } } }
          }
        }
      })
    ]);

    const stories: Story[] = [];

    const addParts = async (
      source: 'album' | 'storybook',
      id: string,
      base: { title: string; description: string | null; cover: string | null; yearRange: string | null },
      memories: StoryMemory[]
    ) => {
      if (memories.length === 0) return; // never show an empty / unverified story
      const coverUrl = await resolveMediaUrl(base.cover);
      const parts = partition(memories);
      for (let i = 0; i < parts.length; i++) {
        const title = parts.length > 1 ? `${base.title} (Part ${i + 1})` : base.title;
        const pages = await buildPages(parts[i], { title, description: base.description, coverUrl, firstName });
        stories.push({
          id: `${source}.${id}.${i + 1}`,
          source,
          title,
          description: base.description,
          coverUrl: coverUrl || pages[0]?.imageUrl || null,
          yearRange: base.yearRange,
          pageCount: pages.length,
          pages
        });
      }
    };

    for (const album of albums) {
      await addParts(
        'album',
        album.id,
        { title: album.title, description: album.description, cover: album.coverImage, yearRange: album.yearRange },
        [...(album.memories as StoryMemory[])].sort(chronological)
      );
    }

    for (const book of storybooks) {
      const memories = book.memories
        .map((link) => link.memory)
        .filter((m) => m && m.deletedAt === null && m.verificationStatus === VerificationStatus.VERIFIED) as unknown as StoryMemory[];
      await addParts(
        'storybook',
        book.id,
        { title: book.title, description: book.description, cover: book.coverImage, yearRange: null },
        memories
      );
    }

    return stories;
  }

  async listStorySummaries(patientId: string): Promise<StorySummary[]> {
    const stories = await this.listStories(patientId);
    return stories.map(({ pages: _pages, ...summary }) => summary);
  }

  async getStory(patientId: string, storyId: string): Promise<Story> {
    const stories = await this.listStories(patientId);
    const story = stories.find((s) => s.id === storyId);
    if (!story) throw new AppError('STORY_NOT_FOUND', 'Story not found.', 404);
    return story;
  }
}

export const storyService = new StoryService();
