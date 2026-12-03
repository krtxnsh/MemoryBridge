import {
  UserRole,
  AccessRole,
  VerificationStatus,
  MemorySource,
  MediaType,
  RoutinePeriod,
  RoutineCategory,
  ReminderStatus
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { put } from '@vercel/blob';
import { embeddingService } from '../src/services/embedding.service.js';
// Reuse the app's shared, adapter-backed Prisma client (Prisma 7 connects via a
// driver adapter, so there is no bare `new PrismaClient()` here).
import { prisma } from '../src/config/prisma.js';
import {  // seed data
  PATIENT,
  PEOPLE,
  RELATIONSHIPS,
  ALBUMS,
  MEMORIES,
  LINKS
} from './seed-data.js';

// ---------------------------------------------------------------------------
// Demo photos. Real royalty-free images (backend/prisma/seed-assets) are
// uploaded to Vercel Blob at build/seed time and referenced by their public
// https URL. resolveMediaUrl() passes https URLs through untouched, and the
// patient app (served statically, no CSP) loads them directly. When no
// BLOB_READ_WRITE_TOKEN is present (local dev), images are simply left null.
// ---------------------------------------------------------------------------
const ASSET_DIR = path.join(process.cwd(), 'prisma', 'seed-assets');
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;

type DemoAsset = { url: string; size: number };

async function uploadDemoAssets(): Promise<Record<string, DemoAsset>> {
  const out: Record<string, DemoAsset> = {};
  if (!BLOB_TOKEN) {
    console.log('No BLOB_READ_WRITE_TOKEN set — skipping demo image upload (images left null).');
    return out;
  }
  if (!fs.existsSync(ASSET_DIR)) {
    console.log(`Seed asset directory not found at ${ASSET_DIR} — skipping demo images.`);
    return out;
  }
  const files = fs.readdirSync(ASSET_DIR).filter((f) => f.toLowerCase().endsWith('.jpg'));
  console.log(`Uploading ${files.length} demo images to Vercel Blob...`);
  for (const f of files) {
    const buf = fs.readFileSync(path.join(ASSET_DIR, f));
    const res = await put(`demo/${f}`, buf, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'image/jpeg',
      token: BLOB_TOKEN
    });
    out[f.replace(/\.jpg$/i, '')] = { url: res.url, size: buf.length };
  }
  return out;
}

const img = (assets: Record<string, DemoAsset>, name?: string): string | null =>
  (name && assets[name]?.url) || null;

// Which face photo represents each person (reused across the family).
const FACE_BY_KEY: Record<string, string> = {
  gopal: 'p_elderman', narayana: 'p_man', saraswati: 'p_elderwoman', shanta: 'p_woman',
  keshava: 'p_youngman', subbarao: 'p_man', lakshmi: 'p_elderwoman', anil: 'p_youngman',
  meera: 'p_woman', deepa: 'p_woman', arjun: 'p_man', nithya: 'p_child'
};
// Album cover photos.
const ALBUM_COVER: Record<string, string> = {
  childhood: 'garden', school: 'badminton', college: 'temple',
  family: 'wedding', bangalore: 'family', grandparent: 'coffee'
};
// Photos attached to individual memories (themed to the memory).
const MEMORY_IMAGE: Record<string, string> = {
  // childhood
  m_house: 'home', m_lullaby_mother: 'lullaby', m_coffee_mother: 'coffee', m_jasmine_courtyard: 'garden',
  m_malnad_rain: 'rain', m_dog_bhima: 'dog', m_river_tunga: 'river',
  // school
  m_pen_father: 'fountain-pen', m_badminton_subbarao: 'badminton', m_keshava_mango: 'mango', m_math_prize: 'classroom',
  // college & first job
  m_mysore_college: 'train', m_jasmine_mysore: 'garden', m_badminton_college: 'badminton',
  m_first_job: 'engineering', m_pen_firstjob: 'pay-day',
  // marriage & young family
  m_wedding: 'wedding', m_coffee_lakshmi: 'coffee', m_lullaby_children: 'lullaby', m_meera_boats: 'rain-boats',
  m_jasmine_garden: 'garden',
  // Bangalore years
  m_badminton_anil: 'badminton', m_career_tank: 'engineering', m_anil_wedding: 'wedding',
  m_meera_teacher: 'teacher', m_retirement: 'family', m_pending_goa: 'family',
  // grandparent years
  m_lullaby_nithya: 'lullaby', m_coffee_arjun: 'coffee', m_jasmine_grandkids: 'garden', m_badminton_arjun: 'badminton'
  // No fitting licence-safe photo yet (SafeImage / album cover fallback is shown instead):
  // m_shanta_rakhi, m_anil_steps, m_move_bangalore, m_diwali_garden
};

async function main() {
  // Guard: Never run in production
  if (process.env.NODE_ENV === 'production') {
    console.error('ERROR: Seed script is strictly forbidden from running in production.');
    process.exit(1);
  }

  console.log('--- Starting MemoryBridge Seed ---');

  // Upload demo photos to Vercel Blob (no-op without a token).
  const assets = await uploadDemoAssets();

  // Idempotency: remove previously seeded demo patient(s) and all their data.
  console.log('Cleaning existing demo data...');
  const existingDemoPatients = await prisma.patientProfile.findMany({ where: { isDemo: true } });
  for (const patient of existingDemoPatients) {
    await prisma.patientProfile.delete({ where: { id: patient.id } });
  }

  // 1. Users (upsert -> idempotent)
  console.log('Seeding demo users...');
  const devPasswordHash = await bcrypt.hash('Password123!', 12);
  const anitaUser = await prisma.user.upsert({
    where: { email: 'anita@example.com' },
    update: { passwordHash: devPasswordHash },
    create: { email: 'anita@example.com', name: 'Anita Rao', passwordHash: devPasswordHash, role: UserRole.CAREGIVER }
  });
  const riyaUser = await prisma.user.upsert({
    where: { email: 'riya@example.com' },
    update: { passwordHash: devPasswordHash },
    create: { email: 'riya@example.com', name: 'Meera Rao', passwordHash: devPasswordHash, role: UserRole.FAMILY_MEMBER }
  });

  // 2. Patient
  console.log(`Seeding patient ${PATIENT.fullName}...`);
  const patient = await prisma.patientProfile.create({
    data: {
      fullName: PATIENT.fullName,
      dateOfBirth: new Date(PATIENT.dateOfBirth),
      profileImage: img(assets, 'p_elderman'),
      preferredLanguage: PATIENT.preferredLanguage,
      biography: PATIENT.biography,
      isDemo: true
    }
  });

  // 3. Access
  await prisma.patientAccess.createMany({
    data: [
      { userId: anitaUser.id, patientId: patient.id, relationship: 'Wife', accessRole: AccessRole.OWNER },
      { userId: riyaUser.id, patientId: patient.id, relationship: 'Daughter', accessRole: AccessRole.FAMILY }
    ]
  });

  // 4. People
  console.log(`Seeding ${PEOPLE.length} people...`);
  const personIdByKey = new Map<string, string>();
  for (const p of PEOPLE) {
    const created = await prisma.person.create({
      data: {
        patientId: patient.id,
        fullName: p.fullName,
        birthYear: p.birthYear ?? null,
        biography: p.biography,
        profileImage: img(assets, FACE_BY_KEY[p.key]),
        confirmedByFamily: true
      }
    });
    personIdByKey.set(p.key, created.id);
  }
  // Link the patient's own person row
  await prisma.patientProfile.update({
    where: { id: patient.id },
    data: { personId: personIdByKey.get('gopal')! }
  });

  // 5. Relationships
  console.log(`Seeding ${RELATIONSHIPS.length} relationships...`);
  await prisma.relationship.createMany({
    data: RELATIONSHIPS.map((r) => ({
      patientId: patient.id,
      personOneId: personIdByKey.get(r.personOne)!,
      personTwoId: personIdByKey.get(r.personTwo)!,
      relationshipType: r.relationshipType,
      description: r.description
    }))
  });

  // 6. Albums
  console.log(`Seeding ${ALBUMS.length} albums...`);
  const albumIdByKey = new Map<string, string>();
  for (const a of ALBUMS) {
    const created = await prisma.album.create({
      data: {
        patientId: patient.id,
        title: a.title,
        colorTheme: a.colorTheme,
        yearRange: a.yearRange,
        description: a.description,
        coverImage: img(assets, ALBUM_COVER[a.key])
      }
    });
    albumIdByKey.set(a.key, created.id);
  }

  // 7. Memories (+ verification rows for verified)
  console.log(`Seeding ${MEMORIES.length} memories...`);
  const memoryIdByKey = new Map<string, string>();
  const verifiedMemoryIds: string[] = [];
  for (const m of MEMORIES) {
    const status = m.status as VerificationStatus;
    const isVerified = status === VerificationStatus.VERIFIED;
    const created = await prisma.memory.create({
      data: {
        patientId: patient.id,
        createdBy: anitaUser.id,
        albumId: albumIdByKey.get(m.albumKey) ?? null,
        title: m.title,
        description: m.description,
        story: m.story,
        audioDescription: m.audioDescription ?? null,
        eventDate: new Date(m.eventDate),
        approximateYear: m.approximateYear,
        location: m.location,
        eventType: m.eventType,
        era: m.era,
        tags: m.tags,
        source: m.source as MemorySource,
        verificationStatus: status,
        approvedById: isVerified ? anitaUser.id : null,
        people: { create: m.peopleKeys.map((k) => ({ personId: personIdByKey.get(k)! })) }
      }
    });
    memoryIdByKey.set(m.key, created.id);

    // Attach a themed demo photo to the memory (storagePath carries a #fragment
    // so each Media row has a unique key while reusing one uploaded image).
    const memAsset = assets[MEMORY_IMAGE[m.key]];
    if (memAsset) {
      await prisma.media.create({
        data: {
          patientId: patient.id,
          memoryId: created.id,
          mediaType: MediaType.IMAGE,
          storagePath: `${memAsset.url}#${m.key}`,
          fileName: `${MEMORY_IMAGE[m.key]}.jpg`,
          mimeType: 'image/jpeg',
          sizeBytes: memAsset.size,
          caption: m.title,
          uploadedBy: anitaUser.id
        }
      });
    }

    if (isVerified) {
      verifiedMemoryIds.push(created.id);
      await prisma.verification.create({
        data: {
          memoryId: created.id,
          verifiedById: anitaUser.id,
          status: VerificationStatus.VERIFIED,
          comments: 'Verified family archive'
        }
      });
    }
  }

  // 8. Memory links (only create when both endpoints exist; narration filters to verified at read time)
  console.log(`Seeding ${LINKS.length} memory links...`);
  for (const link of LINKS) {
    const fromId = memoryIdByKey.get(link.from);
    const toId = memoryIdByKey.get(link.to);
    if (!fromId || !toId) continue;
    await prisma.memoryLink.create({
      data: {
        patientId: patient.id,
        fromMemoryId: fromId,
        toMemoryId: toId,
        linkType: link.linkType,
        connectionNote: link.connectionNote
      }
    });
  }

  // 9. Embed ONLY the verified memories (pending/rejected are never embedded).
  console.log(`Embedding ${verifiedMemoryIds.length} verified memories...`);
  for (const id of verifiedMemoryIds) {
    await embeddingService.embedVerifiedMemory(id);
  }

  // 10. Routine + diary (kept small, warm, consistent with the patient)
  console.log('Seeding routine items...');
  await prisma.routineItem.createMany({
    data: [
      { patientId: patient.id, title: 'Morning Filter Coffee & Garden Walk', scheduledTime: '08:00', period: RoutinePeriod.MORNING, category: RoutineCategory.WALK, notes: 'Filter coffee with Lakshmi, then a gentle walk by the jasmine.', completed: true, reminderStatus: ReminderStatus.ACTIVE, createdBy: anitaUser.id },
      { patientId: patient.id, title: 'Looking Through the Memory Album', scheduledTime: '10:30', period: RoutinePeriod.MORNING, category: RoutineCategory.ACTIVITY, notes: 'A calm activity before lunch.', completed: false, reminderStatus: ReminderStatus.ACTIVE, createdBy: anitaUser.id },
      { patientId: patient.id, title: 'Lunch with Rasam and Rice', scheduledTime: '13:00', period: RoutinePeriod.AFTERNOON, category: RoutineCategory.MEAL, notes: 'Warm rasam rice in the steel tiffin.', completed: false, reminderStatus: ReminderStatus.ACTIVE, createdBy: anitaUser.id },
      { patientId: patient.id, title: 'Afternoon Medicine Reminder', scheduledTime: '14:00', period: RoutinePeriod.AFTERNOON, category: RoutineCategory.MEDICATION, notes: 'Caregiver reminder: check the pillbox.', completed: false, reminderStatus: ReminderStatus.ACTIVE, createdBy: anitaUser.id },
      { patientId: patient.id, title: 'Evening Video Call with Arjun & Nithya', scheduledTime: '18:30', period: RoutinePeriod.EVENING, category: RoutineCategory.FAMILY_CALL, notes: 'The grandchildren love to show their drawings.', completed: false, reminderStatus: ReminderStatus.ACTIVE, createdBy: anitaUser.id }
    ]
  });

  console.log('Seeding diary entry...');
  await prisma.diaryEntry.create({
    data: {
      patientId: patient.id,
      date: new Date('2026-11-01'),
      weather: 'Pleasant & Breezy · 26°C',
      greeting: 'Have a restful evening, Gopal',
      morningNote: 'Gopal enjoyed his filter coffee by the window and watered the jasmine in the garden.',
      afternoonNote: 'Looked through the Grandparent Years album and smiled at Arjun’s badminton medal photo.',
      eveningNote: 'Sang a few lines of the old Jo Jo lullaby and settled down calmly for the night.',
      caregiverSign: 'Written with care by Anita & Meera'
    }
  });

  console.log('--- MemoryBridge Seed Complete! ---');
  console.log('Demo Credentials:');
  console.log('Caregiver: anita@example.com / Password123!');
  console.log('Family:    riya@example.com / Password123!');
  console.log(`Patient: ${PATIENT.fullName} — ${verifiedMemoryIds.length} verified memories, ${LINKS.length} links.`);
}

main()
  .catch((e) => {
    console.error('Seed script failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
