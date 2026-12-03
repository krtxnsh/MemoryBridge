import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import { SenderType } from '@prisma/client';
import { createApp } from '../src/app.js';
import { prisma } from '../src/config/prisma.js';
import { env } from '../src/config/env.js';
import { resetLlmProvider } from '../src/services/llm/index.js';
import { MockLlmProvider } from '../src/services/llm/mock.provider.js';
import { OpenAiLlmProvider } from '../src/services/llm/openai.provider.js';
import {
  detectCommand,
  detectLanguage,
  detectSafety,
  detectSmallTalk,
  generateCaretakerReply,
  mentionsUnsaidName
} from '../src/services/caretaker.service.js';

const SAFE_FALLBACK =
  "I don't have that memory in your family storybook yet. Perhaps someone in your family can tell us more.";

describe('Caretaker intent detection', () => {
  it('detects Hindi, Hinglish and English', () => {
    expect(detectLanguage('कैसे हो आप?')).toBe('hi');
    expect(detectLanguage('aap kaise ho?')).toBe('hinglish');
    expect(detectLanguage('How are you today?')).toBe('en');
  });

  it('flags emergencies and distress, without false alarms on everyday phrases', () => {
    expect(detectSafety('Mujhe seene mein dard ho raha hai')).toBe('urgent');
    expect(detectSafety('I fell down in the bathroom')).toBe('urgent');
    expect(detectSafety("I can't breathe")).toBe('urgent');
    expect(detectSafety('सीने में दर्द है')).toBe('urgent');
    expect(detectSafety('mujhe chakkar aa raha hai')).toBe('concern');
    expect(detectSafety('I feel very sad today')).toBe('concern');
    expect(detectSafety('I fell in love with this song')).toBeNull();
    expect(detectSafety('help me find my glasses')).toBeNull();
    expect(detectSafety('kaise ho?')).toBeNull();
  });

  it('understands commands in Hinglish and English', () => {
    expect(detectCommand('story suna do')).toBe('open_storybook');
    expect(detectCommand('ek kahani sunao')).toBe('open_storybook');
    expect(detectCommand('tell me a story')).toBe('open_storybook');
    expect(detectCommand('gaana chalao')).toBe('play_music');
    expect(detectCommand('play some music please')).toBe('play_music');
    expect(detectCommand('beti ko call karo')).toBe('contact_family');
    expect(detectCommand('call my son')).toBe('contact_family');
    // Life-story narration stays with the verified-memory narrator, not the storybook command.
    expect(detectCommand('tell me my life story')).toBeNull();
  });

  it('recognises small talk', () => {
    expect(detectSmallTalk('namaste')).toBe('greeting');
    expect(detectSmallTalk('akela lag raha hai')).toBe('lonely');
    expect(detectSmallTalk('ek joke sunao')).toBe('joke');
    expect(detectSmallTalk('thank you so much')).toBe('thanks');
  });

  it('rejects LLM replies that name a family member the patient did not mention', () => {
    expect(mentionsUnsaidName('Lakshmi is thinking of you.', 'hello', ['Lakshmi'], 'Gopal')).toBe(true);
    expect(mentionsUnsaidName('That is lovely about Lakshmi.', 'I miss Lakshmi', ['Lakshmi'], 'Gopal')).toBe(false);
    expect(mentionsUnsaidName('Hello Gopal, how are you?', 'hi', ['Gopal Rao'], 'Gopal')).toBe(false);
  });
});

describe('Caretaker LLM small talk', () => {
  const orig = {
    provider: (env as any).LLM_PROVIDER,
    key: (env as any).LLM_API_KEY
  };
  afterEach(() => {
    vi.restoreAllMocks();
    (env as any).LLM_PROVIDER = orig.provider;
    (env as any).LLM_API_KEY = orig.key;
    resetLlmProvider();
  });

  it('never uses the offline mock provider for chat', async () => {
    (env as any).LLM_PROVIDER = 'mock';
    resetLlmProvider();
    const spy = vi.spyOn(MockLlmProvider.prototype, 'generate');
    const out = await generateCaretakerReply({ firstName: 'Gopal', message: 'hello', history: [], knownNames: [] });
    expect(out).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('sends the caretaker prompt + history to a remote LLM and discards invented family names', async () => {
    (env as any).LLM_PROVIDER = 'openai';
    (env as any).LLM_API_KEY = 'test-key';
    resetLlmProvider();
    const spy = vi
      .spyOn(OpenAiLlmProvider.prototype, 'generate')
      .mockResolvedValueOnce({ text: 'I am here with you, Gopal.', provider: 'openai', model: 'm', latencyMs: 1 })
      .mockResolvedValueOnce({ text: 'Your wife Lakshmi will visit soon!', provider: 'openai', model: 'm', latencyMs: 1 });

    const history = [
      { role: 'user' as const, content: 'I had a long day' },
      { role: 'assistant' as const, content: 'Rest a little.' }
    ];
    const ok = await generateCaretakerReply({ firstName: 'Gopal', message: 'kaise ho?', history, knownNames: ['Lakshmi'] });
    expect(ok?.text).toBe('I am here with you, Gopal.');
    const sent = spy.mock.calls[0][0].messages;
    expect(sent[0].content).toContain('pyaar bhare, sabr wale caretaker');
    expect(sent[0].content).toContain('NEVER state, guess or invent');
    expect(sent.map((m: any) => m.content)).toEqual(expect.arrayContaining(['I had a long day', 'Rest a little.', 'kaise ho?']));

    const invented = await generateCaretakerReply({ firstName: 'Gopal', message: 'hello', history: [], knownNames: ['Lakshmi'] });
    expect(invented).toBeNull(); // template is used instead
  });
});

describe('Companion caretaker API', () => {
  const app = createApp();
  const caregiver = {
    email: `caretaker_${Date.now()}@example.com`,
    password: 'Password123!',
    name: 'Care Taker',
    role: 'CAREGIVER'
  };
  let token: string;
  let tabletToken: string;
  let patientId: string;
  const origProvider = (env as any).LLM_PROVIDER;

  async function say(text: string) {
    const res = await request(app)
      .post(`/api/v1/patients/${patientId}/companion/message`)
      .set('Authorization', `Bearer ${tabletToken}`)
      .send({ text });
    expect(res.status).toBe(200);
    return res.body.data;
  }

  beforeAll(async () => {
    (env as any).LLM_PROVIDER = 'mock';
    resetLlmProvider();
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
  });

  afterAll(() => {
    (env as any).LLM_PROVIDER = origProvider;
    resetLlmProvider();
  });

  it('answers an emergency with a fixed safety reply, no LLM, and leaves an audit alert', async () => {
    const spy = vi.spyOn(MockLlmProvider.prototype, 'generate');
    const out = await say('Mujhe seene mein dard ho raha hai');
    expect(out.answerSource).toBe('safety');
    expect(out.escalation).toEqual({ level: 'urgent', notifyCaregiver: true });
    expect(out.reply.toLowerCase()).toContain('caregiver');
    expect(out.language).toBe('hinglish');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    const alert = await prisma.auditLog.findFirst({ where: { patientId, action: 'COMPANION_SAFETY_ALERT_URGENT' } });
    expect(alert).not.toBeNull();
  });

  it('turns chat commands into app actions', async () => {
    expect((await say('story suna do')).action).toBe('open_storybook');
    expect((await say('gaana chalao')).action).toBe('play_music');
    expect((await say('call my daughter')).action).toBe('contact_family');
  });

  it('chats warmly in the patient’s language and stores null memory provenance (rule 5)', async () => {
    const out = await say('Namaste, aap kaise ho?');
    expect(out.answerSource).toBe('caretaker');
    expect(out.language).toBe('hinglish');
    expect(out.reply).not.toBe(SAFE_FALLBACK);
    expect(out.memoryCard).toBeNull();
    const last = await prisma.message.findFirst({
      where: { conversation: { patientId }, senderType: SenderType.COMPANION },
      orderBy: { createdAt: 'desc' }
    });
    expect(last?.relatedMemoryId).toBeNull();
    expect(last?.retrievalScore).toBeNull();
  });

  it('still returns the exact safe fallback for questions about the past with no verified memory', async () => {
    const spy = vi.spyOn(MockLlmProvider.prototype, 'generate');
    const out = await say('Do you remember my wedding in Paris?');
    expect(out.reply).toBe(SAFE_FALLBACK);
    expect(out.answerSource).toBe('fallback');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('keeps past-tense personal statements on the safe fallback path', async () => {
    const out = await say('My brother was an engineer');
    expect(out.answerSource).toBe('fallback');
    expect(out.reply).toBe(SAFE_FALLBACK);
  });
});
