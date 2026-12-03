export type VerificationStatus = 'verified' | 'pending' | 'ai-suggested';

export interface Person {
  id: string;
  name: string;
  relationship: string; // e.g. "Wife", "Daughter", "Grandson", "Lifelong Friend"
  bio: string;
  birthYear?: number;
  avatarUrl: string;
  isMainPatient?: boolean;
  confirmedByFamily: boolean;
  sharedMemoryCount: number;
}

export interface MemoryMedia {
  id: string;
  url: string;
  type: 'image' | 'video';
  caption: string;
  date?: string;
}

export interface Memory {
  id: string;
  title: string;
  year: number;
  dateStr: string; // e.g. "April 13, 1998"
  location: string;
  albumId: string;
  peopleIds: string[];
  media: MemoryMedia[];
  story: string;
  audioDescription?: string;
  status: VerificationStatus;
  source: 'family_submitted' | 'caregiver' | 'ai_drafted';
  approvedBy?: string;
  era: 'Childhood' | 'First School' | 'College' | 'Career' | 'Wedding & Family' | 'Golden Years';
  tags: string[];
  songId?: string;
  mapCoordinates?: { x: number; y: number; label: string }; // For illustrated map
}

export interface Album {
  id: string;
  title: string;
  coverUrl: string;
  colorTheme: string; // e.g., 'blue', 'gold', 'coral', 'amber', 'sage'
  yearRange: string;
  description: string;
  memoryCount: number;
}

export interface Storybook {
  id: string;
  title: string;
  description: string;
  coverUrl: string;
  status: 'draft' | 'published';
  generatedStory: string;
  memoryCount: number;
  // Ordered memory ids as curated by the caregiver. For patient/viewer/family
  // sessions the backend returns ONLY the verified memories in the storybook.
  memoryIds: string[];
}

export interface RoutineItem {
  id: string;
  title: string;
  time: string; // "10:00 AM"
  period: 'Morning' | 'Afternoon' | 'Evening';
  category: 'activity' | 'meal' | 'medication' | 'family_call' | 'walk';
  notes: string;
  completed: boolean;
  reminderStatus: 'Active' | 'Dismissed';
}

export interface Song {
  id: string;
  title: string;
  artist: string;
  /** Short mood label shown on the record, e.g. "Gentle morning". */
  era: string;
  coverGradient: string;
  duration: string;
  /** Playable audio file (local /audio/music/*.mp3, royalty-free). */
  audioUrl: string;
  /** Attribution line required by the track's licence. */
  credit: string;
  relatedMemoryId?: string;
  /** Keyword used to show a related memory photo (matched against memory titles/tags). */
  memoryHint?: string;
  note: string;
}

export interface DiaryEntry {
  id: string;
  dateStr: string;
  weather: string;
  greeting: string;
  morningNote: string;
  afternoonNote: string;
  eveningNote: string;
  caregiverSign: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'companion';
  text: string;
  timestamp: string;
  memoryCard?: Memory;
  suggestedPrompts?: string[];
  isAudioPlaying?: boolean;
  /** App action requested from chat ("story suna do" -> open_storybook). */
  action?: 'open_storybook' | 'play_music' | 'contact_family' | null;
  /** Set when the patient signalled pain, an emergency or deep sadness. */
  escalation?: { level: 'urgent' | 'concern'; notifyCaregiver: boolean } | null;
  /** Language the patient wrote in, so the reply is spoken in the same language. */
  language?: 'en' | 'hi' | 'hinglish';
}

export interface ActivityCard {
  id: string;
  title: string;
  description: string;
  duration: string;
  type: 'puzzle' | 'coloring' | 'matching' | 'music_story';
  icon: string;
  badge: string;
}

// ---- Paged storybooks (built server-side from VERIFIED memories only) ----
export type StoryMood =
  | 'calm' | 'peaceful' | 'joyful' | 'tender' | 'rainy' | 'festive' | 'proud' | 'nostalgic' | 'warm';
export type StoryAudioCue = 'birds' | 'rain' | 'river' | 'piano' | 'none';

export interface StoryPage {
  pageNumber: number;
  text: string;
  imageKeyword: string;
  imageUrl: string | null;
  mood: StoryMood;
  audioCue: StoryAudioCue;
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
