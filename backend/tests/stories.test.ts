import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { VerificationStatus } from '@prisma/client';
import { createApp } from '../src/app.js';
import { prisma } from '../src/config/prisma.js';
import { moodFor, splitIntoPages, imageKeywordFor, MAX_MEMORY_PAGES } from '../src/services/story.service.js';

describe('Paged storybooks (verified memories only)', () => {
  const app = createApp();
  const caregiver = {
    email: `stories_care_${Date.now()}@example.com`,
    password: 'Password123!',
    name: 'Story Carer',
    role: 'CAREGIVER'
  };

  let token: string;
  let tabletToken: string;
  let patientId: string;
  let albumId: string;
  let emptyAlbumId: string;
  const ids: Record<string, string> = {};

  async function createMemory(body: any): Promise<string> {
    const res = await request(app)
      .post(`/api/v1/patients/${patientId}/memories`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
    expect(res.status).toBe(201);
    return res.body.data.id;
  }
  async function verify(id: string) {
    const res = await request(app)
      .post(`/api/v1/memories/${id}/verify`)
      .set('Authorization', `Bearer ${token}`)
      .send({ comments: 'ok' });
    expect(res.status).toBe(200);
  }
  async function listStories(auth = tabletToken) {
    return request(app).get(`/api/v1/patients/${patientId}/stories`).set('Authorization', `Bearer ${auth}`);
  }
  async function getStory(id: string) {
    const res = await request(app)
      .get(`/api/v1/patients/${patientId}/stories/${id}`)
      .set('Authorization', `Bearer ${tabletToken}`);
    expect(res.status).toBe(200);
    return res.body.data;
  }

  beforeAll(async () => {
    token = (await request(app).post('/api/v1/auth/register').send(caregiver)).body.data.accessToken;
    patientId = (
      await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${token}`)
        .send({ fullName: 'Gopal Rao', relationship: 'Primary Caregiver' })
    ).body.data.id;
    tabletToken = (
      await request(app)
        .post(`/api/v1/patients/${patientId}/patient-sessions`)
        .set('Authorization', `Bearer ${token}`)
        .send({ durationMinutes: 60 })
    ).body.data.sessionToken;

    albumId = (
      await prisma.album.create({
        data: { patientId, title: 'Garden Years', description: 'Mornings among the jasmine.', yearRange: '1960 – 1990' }
      })
    ).id;
    emptyAlbumId = (await prisma.album.create({ data: { patientId, title: 'Only Drafts' } })).id;

    // Created out of order on purpose to prove chronological sorting.
    ids.wedding = await createMemory({
      title: 'Wedding by the Temple', approximateYear: 1972, era: 'Marriage', eventType: 'wedding',
      location: 'Thirthahalli, Karnataka', tags: ['wedding', 'temple'], personIds: [], albumId,
      story: 'You married in a warm temple ceremony. The bells rang all morning.'
    });
    ids.rain = await createMemory({
      title: 'Monsoon Paper Boats', approximateYear: 1956, era: 'Childhood', eventType: 'play',
      location: 'Thirthahalli', tags: ['monsoon', 'paper boats'], personIds: [], albumId,
      story: 'You raced paper boats in the monsoon water. You came home soaked and laughing.'
    });
    ids.garden = await createMemory({
      title: 'The Jasmine Garden', approximateYear: 1984, era: 'Family', eventType: 'home',
      location: 'Bangalore', tags: ['jasmine', 'garden'], personIds: [], albumId,
      story:
        'You planted jasmine in the new garden. You watered it every evening. Soon the lane smelled sweet. ' +
        'Neighbours stopped to smell the flowers. Lakshmi strung them into garlands.'
    });
    for (const id of [ids.wedding, ids.rain, ids.garden]) await verify(id);

    // Negatives: pending (never verified) and rejected memories in the same album.
    ids.pending = await createMemory({
      title: 'Pending Goa Trip', approximateYear: 1999, era: 'Family', eventType: 'travel', location: 'Goa',
      tags: ['beach'], personIds: [], albumId, story: 'PENDING-SECRET a draft Goa beach trip awaiting review.'
    });
    ids.rejected = await createMemory({
      title: 'Lottery Car', approximateYear: 2006, era: 'Later', eventType: 'other', location: 'Bangalore',
      tags: ['car'], personIds: [], albumId, story: 'REJECTED-SECRET winning a car that never happened.'
    });
    await prisma.memory.update({ where: { id: ids.rejected }, data: { verificationStatus: VerificationStatus.REJECTED } });

    // An album that only holds a pending memory must not become a story.
    await createMemory({
      title: 'Draft Only', approximateYear: 2000, era: 'Later', eventType: 'other', location: 'Mysore',
      tags: [], personIds: [], albumId: emptyAlbumId, story: 'PENDING-SECRET draft only.'
    });
  });

  it('requires authentication', async () => {
    const res = await request(app).get(`/api/v1/patients/${patientId}/stories`);
    expect(res.status).toBe(401);
  });

  it('lists only stories that have verified memories, readable from the patient tablet', async () => {
    const res = await listStories();
    expect(res.status).toBe(200);
    const titles = res.body.data.map((s: any) => s.title);
    expect(titles).toContain('Garden Years');
    expect(titles).not.toContain('Only Drafts');
    for (const s of res.body.data) expect(s.pages).toBeUndefined(); // summaries only
  });

  it('builds numbered pages with the required shape, opening first and closing last', async () => {
    const story = await getStory(`album.${albumId}.1`);
    expect(story.pages.length).toBe(story.pageCount);
    story.pages.forEach((p: any, i: number) => {
      expect(p.pageNumber).toBe(i + 1);
      for (const k of ['text', 'imageKeyword', 'mood', 'audioCue']) expect(typeof p[k]).toBe('string');
      expect('imageUrl' in p).toBe(true);
      expect(p.text.length).toBeGreaterThan(0);
    });
    expect(story.pages[0].kind).toBe('opening');
    expect(story.pages[0].text).toContain('Mornings among the jasmine.');
    expect(story.pages.at(-1).kind).toBe('closing');
    expect(story.pages.at(-1).audioCue).toBe('piano');
  });

  it('never shows pending or rejected memories on any page', async () => {
    const story = await getStory(`album.${albumId}.1`);
    const allText = JSON.stringify(story);
    expect(allText).not.toContain('PENDING-SECRET');
    expect(allText).not.toContain('REJECTED-SECRET');
    const memoryIds = new Set(story.pages.map((p: any) => p.memoryId).filter(Boolean));
    expect(memoryIds.has(ids.pending)).toBe(false);
    expect(memoryIds.has(ids.rejected)).toBe(false);
  });

  it('orders memory pages chronologically and uses the verified text verbatim', async () => {
    const story = await getStory(`album.${albumId}.1`);
    const order = story.pages.filter((p: any) => p.kind === 'memory').map((p: any) => p.memoryId);
    const firstSeen = order.filter((id: string, i: number) => order.indexOf(id) === i);
    expect(firstSeen).toEqual([ids.rain, ids.wedding, ids.garden]);
    const rainPage = story.pages.find((p: any) => p.memoryId === ids.rain);
    expect(rainPage.text).toBe('You raced paper boats in the monsoon water. You came home soaked and laughing.');
    expect(rainPage.mood).toBe('rainy');
    expect(rainPage.audioCue).toBe('rain');
  });

  it('splits a long verified story into short pages', async () => {
    const story = await getStory(`album.${albumId}.1`);
    const gardenPages = story.pages.filter((p: any) => p.memoryId === ids.garden);
    expect(gardenPages.length).toBe(2);
    for (const p of gardenPages) expect(p.text.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(3);
  });

  it('drops a memory from the story as soon as editing sends it back to PENDING (rule 6)', async () => {
    const edit = await request(app)
      .patch(`/api/v1/memories/${ids.wedding}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ story: 'You married in a warm temple ceremony. Edited text.' });
    expect(edit.status).toBe(200);
    const story = await getStory(`album.${albumId}.1`);
    expect(story.pages.some((p: any) => p.memoryId === ids.wedding)).toBe(false);
    await verify(ids.wedding); // restore for later tests
  });

  it('splits long caregiver storybooks into parts of at most 10 pages', async () => {
    const memoryIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = await createMemory({
        title: `Garden Day ${i}`, approximateYear: 1990 + i, era: 'Later', eventType: 'home', location: 'Bangalore',
        tags: ['garden'], personIds: [], story: `A calm garden day number ${i}. The flowers were bright.`
      });
      await verify(id);
      memoryIds.push(id);
    }
    const book = await request(app)
      .post(`/api/v1/patients/${patientId}/storybooks`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Ten Garden Days', memoryIds });
    expect(book.status).toBe(201);

    const res = await listStories();
    const parts = res.body.data.filter((s: any) => s.source === 'storybook' && s.title.startsWith('Ten Garden Days'));
    expect(parts.length).toBe(2);
    for (const p of parts) {
      expect(p.pageCount).toBeLessThanOrEqual(MAX_MEMORY_PAGES + 2);
      expect(p.pageCount).toBeGreaterThanOrEqual(3);
    }
  });

  it('rejects malformed story ids and 404s unknown ones', async () => {
    const bad = await request(app)
      .get(`/api/v1/patients/${patientId}/stories/not-a-story`)
      .set('Authorization', `Bearer ${tabletToken}`);
    expect(bad.status).toBe(400);
    const missing = await request(app)
      .get(`/api/v1/patients/${patientId}/stories/album.00000000-0000-4000-8000-000000000000.1`)
      .set('Authorization', `Bearer ${tabletToken}`);
    expect(missing.status).toBe(404);
  });
});

describe('Story page helpers', () => {
  it('maps moods and ambience from the memory itself', () => {
    expect(moodFor({ tags: ['monsoon'], eventType: 'play', title: '' })).toEqual({ mood: 'rainy', audioCue: 'rain' });
    expect(moodFor({ tags: ['jasmine', 'garden'], eventType: 'home', title: '' }).audioCue).toBe('birds');
    expect(moodFor({ tags: ['lullaby'], eventType: 'ritual', title: '' }).audioCue).toBe('piano');
    expect(moodFor({ tags: ['river'], eventType: 'play', title: '' }).audioCue).toBe('river');
    expect(moodFor({ tags: [], eventType: 'other', title: 'Something' })).toEqual({ mood: 'nostalgic', audioCue: 'none' });
  });

  it('never leaves a one-sentence orphan page', () => {
    const pages = splitIntoPages('One. Two. Three. Four.');
    expect(pages).toEqual(['One. Two. Three. Four.']);
    expect(splitIntoPages('One. Two. Three. Four. Five.')).toEqual(['One. Two. Three.', 'Four. Five.']);
  });

  it('builds a short image keyword from tags and place', () => {
    expect(imageKeywordFor({ tags: ['coffee', 'filter coffee', 'mother', 'morning'], location: 'Thirthahalli, Karnataka' }))
      .toBe('coffee filter mother thirthahalli');
  });
});
