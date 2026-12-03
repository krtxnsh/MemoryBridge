import { VerificationStatus, SenderType } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { formatDisplayTime } from './routine.service.js';
import { embeddingService } from './embedding.service.js';
import { generateGroundedReply, getLlmProvider } from './llm/index.js';
import { buildNarration } from './narration.service.js';
import { resolveMediaUrl } from '../utils/media-url.js';
import {
  ChatLanguage,
  CompanionAction,
  SafetyLevel,
  SmallTalkKind,
  commandReply,
  detectCommand,
  detectLanguage,
  detectSafety,
  detectSmallTalk,
  generateCaretakerReply,
  isMemoryQuestion,
  safetyReply,
  smallTalkReply,
  suggestedPromptsFor
} from './caretaker.service.js';
import type { LlmMessage } from './llm/types.js';

/** Personal/past content must stay memory-grounded (exact fallback if nothing verified matches). */
function looksPersonal(text: string): boolean {
  return (
    isMemoryQuestion(text) ||
    /\b(was|were|did|used to|back then|years ago|ago|once|my|mine|our|tha|thi|purana|purane|pehle|bachpan|mera|meri|mere|hamara|hamari)\b/i.test(text) ||
    /था|थी|थे|पहले|मेरा|मेरी|मेरे|हमारा|हमारी/.test(text)
  );
}

const UNKNOWN_MEMORY_REPLY =
  "I don't have that memory in your family storybook yet. Perhaps someone in your family can tell us more.";

export class CompanionService {
  async getState(patientId: string) {
    const patient = await prisma.patientProfile.findFirst({
      where: { id: patientId, deletedAt: null }
    });

    if (!patient) {
      throw new AppError('PATIENT_NOT_FOUND', 'Patient resource not found.', 404);
    }

    const firstName = patient.fullName.split(' ')[0] || patient.fullName;

    // Parallel count queries
    const [verifiedMemoryCount, routineCount, latestConversation] = await Promise.all([
      prisma.memory.count({
        where: { patientId, deletedAt: null, verificationStatus: VerificationStatus.VERIFIED }
      }),
      prisma.routineItem.count({
        where: { patientId, completed: false }
      }),
      prisma.conversation.findFirst({
        where: { patientId },
        orderBy: { createdAt: 'desc' },
        include: {
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 5
          }
        }
      })
    ]);

    return {
      patientName: patient.fullName,
      firstName,
      mascotState: 'friendly',
      welcomeMessage: `Hello ${firstName}! Would you like to revisit a beautiful memory together today?`,
      suggestedPrompts: [
        'Tell me about my family',
        'What happened on my wedding day?',
        'Tell me about my childhood',
        "Let's check my routine for today"
      ],
      verifiedMemoryCount,
      upcomingRoutineCount: routineCount,
      recentConversationId: latestConversation?.id || null,
      explanation: (() => {
        const llm = getLlmProvider();
        return llm
          ? `Rule-based memory companion with verified semantic retrieval, phrased by the ${llm.name} LLM (grounded, verified-memory only).`
          : 'Rule-based memory companion with verified semantic retrieval';
      })()
    };
  }

  async processMessage(
    patientId: string,
    text: string,
    context?: { screen?: string },
    actor?: { userId?: string; patientSessionId?: string }
  ) {
    const patient = await prisma.patientProfile.findFirst({
      where: { id: patientId, deletedAt: null }
    });

    if (!patient) {
      throw new AppError('PATIENT_NOT_FOUND', 'Patient resource not found.', 404);
    }

    const firstName = patient.fullName.split(' ')[0] || patient.fullName;
    const lowerText = text.toLowerCase();
    const lang = detectLanguage(text);

    // A. SAFETY first: pain, falls, breathing trouble, emergencies, deep sadness.
    // Fixed reply telling the patient to alert their caregiver/doctor — never the LLM.
    const safety = detectSafety(text);
    if (safety) {
      return this.finishCaretaker(patientId, text, actor, {
        reply: safetyReply(safety, firstName, lang),
        intent: 'safety',
        lang,
        escalation: safety
      });
    }

    // B. COMMANDS: "story suna do" / "gaana chalao" / "family ko call karo".
    const action = detectCommand(text);
    if (action) {
      return this.finishCaretaker(patientId, text, actor, {
        reply: commandReply(action, firstName, lang),
        intent: 'command',
        lang,
        action
      });
    }

    // C. SMALL TALK (greetings, feelings, jokes...) that is not about the past.
    const smallTalk = detectSmallTalk(text);
    if (smallTalk && !looksPersonal(text)) {
      return this.caretakerSmallTalk(patientId, text, smallTalk, firstName, lang, actor);
    }

    // 0. Life-story narration intent ("tell me my life story", "about my
    // childhood", "about my mother"). Retrieves verified memories for the scope,
    // sorts them chronologically, follows curated related-memory links, and
    // narrates — grounded, never inventing. If the scope has no verified memory
    // it returns the exact safe fallback without calling the LLM.
    const narration = await buildNarration(patientId, text, firstName);
    if (narration) {
      return this.finishNarration(patientId, text, narration, actor);
    }

    // 1. Search only VERIFIED memories inside the active patient workspace.
    const [retrievedMemories, promptMemories] = await Promise.all([
      embeddingService.retrieveVerified(patientId, text, 3),
      prisma.memory.findMany({
        where: {
          patientId,
          deletedAt: null,
          verificationStatus: VerificationStatus.VERIFIED
        },
        select: { title: true },
        orderBy: { createdAt: 'desc' },
        take: 3
      })
    ]);

    // 2. Fetch Routine items
    const routineItems = await prisma.routineItem.findMany({
      where: { patientId },
      orderBy: { scheduledTime: 'asc' }
    });

    // 3. Routine intent detection
    const isRoutineQuery =
      lowerText.includes('routine') ||
      lowerText.includes('schedule') ||
      lowerText.includes('medicine') ||
      lowerText.includes('pill') ||
      lowerText.includes('walk') ||
      lowerText.includes('lunch') ||
      lowerText.includes('dinner') ||
      lowerText.includes('breakfast');

    const matchedRoutine = isRoutineQuery
      ? routineItems
          .filter((r) => !r.completed)
          .sort((a, b) => {
            const aWords = a.title.toLowerCase().split(/\s+/);
            const bWords = b.title.toLowerCase().split(/\s+/);
            const aMatch = aWords.some((w) => w.length > 3 && lowerText.includes(w));
            const bMatch = bWords.some((w) => w.length > 3 && lowerText.includes(w));
            if (aMatch && !bMatch) return -1;
            if (!aMatch && bMatch) return 1;
            return a.scheduledTime.localeCompare(b.scheduledTime);
          })
      : [];

    // 4. Formulate a deterministic, grounded companion response.
    let reply = '';
    const suggestedMemories = retrievedMemories.map(({ memory }) => memory);
    const topRetrieval = retrievedMemories[0] || null;
    const suggestedRoutine = matchedRoutine.slice(0, 3);
    const answerRetrieval = isRoutineQuery && suggestedRoutine.length > 0 ? null : topRetrieval;

    // Grounded facts: the ONLY material an LLM is ever allowed to rephrase.
    const groundedFacts: string[] = [];

    if (isRoutineQuery && suggestedRoutine.length > 0) {
      const nextItem = suggestedRoutine[0];
      reply = `Let's check your schedule, ${firstName}. You have "${nextItem.title}" coming up at ${formatDisplayTime(nextItem.scheduledTime)}. We can take our time and do it together!`;
      for (const item of suggestedRoutine) {
        groundedFacts.push(`You have "${item.title}" scheduled at ${formatDisplayTime(item.scheduledTime)}.`);
      }
    } else if (suggestedMemories.length > 0) {
      const topMem = suggestedMemories[0];
      const groundedDetail = topMem.description || topMem.story;
      reply = `Your family storybook has a verified memory called "${topMem.title}" from ${topMem.approximateYear || topMem.era}. ${groundedDetail} Would you like to look at the photos together?`;
      for (const mem of suggestedMemories.slice(0, 2)) {
        const when = mem.approximateYear || mem.era || '';
        const where = mem.location ? `, ${mem.location}` : '';
        const people = (mem.people || [])
          .map((p: any) => p.person?.fullName)
          .filter(Boolean)
          .join(', ');
        const peoplePart = people ? ` With ${people}.` : '';
        groundedFacts.push(
          `"${mem.title}"${when ? ` (${when}${where})` : where}: ${mem.description || mem.story}.${peoplePart}`.trim()
        );
      }
    } else if (!looksPersonal(text)) {
      // Not about the patient's past (e.g. "aaj mausam kaisa hai?"): reply as a
      // caretaker. Nothing personal is stated; no memory is claimed.
      return this.caretakerSmallTalk(patientId, text, 'default', firstName, lang, actor);
    } else {
      // Never substitute an unrelated memory or invent a family fact.
      reply = UNKNOWN_MEMORY_REPLY;
    }

    // 5. Optional LLM phrasing layer. The LLM only ever rephrases the grounded
    // facts above; when there are no facts (fallback case) it is never called, so
    // it can never invent personal history, override verification, or leak a
    // pending memory. Any provider error/timeout keeps the deterministic reply.
    let answerSource: 'llm' | 'rule_based' | 'fallback' =
      groundedFacts.length > 0 ? 'rule_based' : 'fallback';
    let llmMeta: { provider: string; model: string; latencyMs: number } | null = null;

    if (groundedFacts.length > 0) {
      const phrased = await generateGroundedReply({
        firstName,
        question: text,
        facts: groundedFacts
      });
      if (phrased) {
        reply = phrased.text;
        answerSource = 'llm';
        llmMeta = { provider: phrased.provider, model: phrased.model, latencyMs: phrased.latencyMs };
      }
    }

    // 6. Record conversation turn transactionally
    const conversation = await prisma.$transaction(async (tx) => {
      // Find or create conversation
      let conv = await tx.conversation.findFirst({
        where: { patientId },
        orderBy: { createdAt: 'desc' }
      });

      if (!conv) {
        conv = await tx.conversation.create({
          data: {
            patientId,
            userId: actor?.userId || null,
            patientSessionId: actor?.patientSessionId || null
          }
        });
      }

      // Record User Message
      await tx.message.create({
        data: {
          conversationId: conv.id,
          senderType: SenderType.USER,
          messageText: text
        }
      });

      // Record Companion Message
      await tx.message.create({
        data: {
          conversationId: conv.id,
          senderType: SenderType.COMPANION,
          messageText: reply,
          relatedMemoryId: answerRetrieval?.memory.id || null,
          retrievalScore: answerRetrieval?.score || null
        }
      });

      return conv;
    });

    const serializedMemories = await Promise.all(suggestedMemories.map(async (m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      story: m.story,
      eventDate: m.eventDate,
      approximateYear: m.approximateYear,
      location: m.location,
      era: m.era,
      verificationStatus: m.verificationStatus,
      album: m.album,
      people: m.people.map((p) => ({
        id: p.person.id,
        fullName: p.person.fullName,
        profileImage: p.person.profileImage
      })),
      retrievalScore: retrievedMemories.find((result) => result.memory.id === m.id)?.score || null,
      media: await Promise.all(
        m.media.map(async (med) => ({
          id: med.id,
          mediaType: med.mediaType,
          fileName: med.fileName,
          mimeType: med.mimeType,
          caption: med.caption,
          url: await resolveMediaUrl(med.storagePath)
        }))
      )
    })));

    return {
      conversationId: conversation.id,
      reply,
      memoryCard: serializedMemories[0] || null,
      suggestedMemories: serializedMemories,
      suggestedPrompts: promptMemories.map((memory) => `Tell me about ${memory.title}`),
      suggestedRoutine: suggestedRoutine.map((r) => ({
        id: r.id,
        title: r.title,
        scheduledTime: r.scheduledTime,
        displayTime: formatDisplayTime(r.scheduledTime),
        period: r.period,
        category: r.category,
        completed: r.completed
      })),
      retrieval: answerRetrieval ? {
        supportingMemoryId: answerRetrieval.memory.id,
        score: answerRetrieval.score,
        ...embeddingService.metadata
      } : {
        supportingMemoryId: null,
        score: null,
        ...embeddingService.metadata
      },
      // Provenance so the UI can tell the patient/caregiver where the answer came
      // from: 'llm' (grounded phrasing), 'rule_based' (deterministic template from
      // verified facts), or 'fallback' (no verified memory — honest "I don't know").
      answerSource,
      grounding: {
        source: answerSource,
        usedVerifiedMemory: Boolean(answerRetrieval),
        supportingMemoryId: answerRetrieval?.memory.id || null,
        llm: llmMeta
      },
      explanation:
        answerSource === 'fallback'
          ? 'No verified memory matched; returned the safe fallback without generating any content.'
          : answerSource === 'llm'
            ? `Answer phrased by the ${llmMeta?.provider} LLM strictly from verified memory facts (grounded, no invention).`
            : 'Deterministic companion grounded by verified semantic memory retrieval.'
    };
  }

  /** Recent turns of this patient's conversation, oldest first, for the caretaker LLM. */
  private async recentHistory(patientId: string): Promise<LlmMessage[]> {
    const rows = await prisma.message.findMany({
      where: { conversation: { patientId } },
      orderBy: { createdAt: 'desc' },
      take: 12,
      select: { senderType: true, messageText: true }
    });
    return rows.reverse().map((r) => ({
      role: r.senderType === SenderType.USER ? ('user' as const) : ('assistant' as const),
      content: r.messageText
    }));
  }

  private async caretakerSmallTalk(
    patientId: string,
    text: string,
    kind: SmallTalkKind,
    firstName: string,
    lang: ChatLanguage,
    actor?: { userId?: string; patientSessionId?: string }
  ) {
    const [history, people] = await Promise.all([
      this.recentHistory(patientId),
      prisma.person.findMany({ where: { patientId }, select: { fullName: true } })
    ]);
    const llm = await generateCaretakerReply({
      firstName,
      message: text,
      history,
      knownNames: people.map((p) => p.fullName)
    });
    return this.finishCaretaker(patientId, text, actor, {
      reply: llm?.text || smallTalkReply(kind, firstName, lang, Date.now()),
      intent: 'smalltalk',
      lang,
      llm: llm ? { provider: llm.provider, model: llm.model, latencyMs: llm.latencyMs } : null
    });
  }

  /**
   * Persist a caretaker turn (no memory involved: supportingMemoryId/retrievalScore
   * are stored as null — rule 5) and shape the response like every other answer.
   */
  private async finishCaretaker(
    patientId: string,
    text: string,
    actor: { userId?: string; patientSessionId?: string } | undefined,
    turn: {
      reply: string;
      intent: 'safety' | 'command' | 'smalltalk';
      lang: ChatLanguage;
      action?: CompanionAction;
      escalation?: SafetyLevel;
      llm?: { provider: string; model: string; latencyMs: number } | null;
    }
  ) {
    const conversation = await prisma.$transaction(async (tx) => {
      let conv = await tx.conversation.findFirst({ where: { patientId }, orderBy: { createdAt: 'desc' } });
      if (!conv) {
        conv = await tx.conversation.create({
          data: { patientId, userId: actor?.userId || null, patientSessionId: actor?.patientSessionId || null }
        });
      }
      await tx.message.create({ data: { conversationId: conv.id, senderType: SenderType.USER, messageText: text } });
      await tx.message.create({
        data: {
          conversationId: conv.id,
          senderType: SenderType.COMPANION,
          messageText: turn.reply,
          relatedMemoryId: null,
          retrievalScore: null
        }
      });
      return conv;
    });

    // Leave a trail the caregiver can see when the patient signalled distress.
    if (turn.escalation) {
      await prisma.auditLog
        .create({
          data: {
            patientId,
            actorId: actor?.userId || null,
            action: turn.escalation === 'urgent' ? 'COMPANION_SAFETY_ALERT_URGENT' : 'COMPANION_SAFETY_ALERT',
            resourceType: 'Conversation',
            resourceId: conversation.id,
            metadata: { level: turn.escalation, language: turn.lang }
          }
        })
        .catch(() => undefined);
    }

    const answerSource = turn.intent === 'safety' ? 'safety' : turn.intent === 'command' ? 'command' : 'caretaker';
    return {
      conversationId: conversation.id,
      reply: turn.reply,
      memoryCard: null,
      suggestedMemories: [],
      suggestedPrompts: suggestedPromptsFor(turn.lang),
      suggestedRoutine: [],
      retrieval: { supportingMemoryId: null, score: null, ...embeddingService.metadata },
      answerSource,
      grounding: {
        source: answerSource,
        usedVerifiedMemory: false,
        supportingMemoryId: null,
        llm: turn.llm ?? null
      },
      intent: turn.intent,
      language: turn.lang,
      action: turn.action ?? null,
      escalation: turn.escalation
        ? { level: turn.escalation, notifyCaregiver: true }
        : null,
      explanation:
        turn.intent === 'safety'
          ? 'Possible distress detected; returned a fixed safety reply asking the patient to alert their caregiver or doctor. No LLM used.'
          : turn.intent === 'command'
            ? `Recognised a request (${turn.action}); no memory or LLM involved.`
            : turn.llm
              ? `Caretaker small talk by the ${turn.llm.provider} LLM, instructed never to state personal history; family names it was not told are rejected.`
              : 'Caretaker small talk from a fixed caring template; no personal history stated.'
    };
  }

  private serializeMemory(m: any) {
    return {
      id: m.id,
      title: m.title,
      description: m.description,
      story: m.story,
      eventDate: m.eventDate,
      approximateYear: m.approximateYear,
      location: m.location,
      era: m.era,
      verificationStatus: m.verificationStatus,
      album: m.album || null,
      people: (m.people || []).map((p: any) => ({
        id: p.person.id,
        fullName: p.person.fullName,
        profileImage: p.person.profileImage
      })),
      retrievalScore: null,
      media: (m.media || []).map((med: any) => ({
        id: med.id,
        mediaType: med.mediaType,
        fileName: med.fileName,
        mimeType: med.mimeType,
        caption: med.caption,
        url: null
      }))
    };
  }

  private async finishNarration(
    patientId: string,
    text: string,
    narration: Awaited<ReturnType<typeof buildNarration>>,
    actor?: { userId?: string; patientSessionId?: string }
  ) {
    const n = narration!;

    // Persist the turn; the primary supporting memory id (earliest in the story)
    // is stored on the companion message, satisfying the "store its supporting
    // memoryId" rule. The full list of used ids is returned in the response.
    const conversation = await prisma.$transaction(async (tx) => {
      let conv = await tx.conversation.findFirst({ where: { patientId }, orderBy: { createdAt: 'desc' } });
      if (!conv) {
        conv = await tx.conversation.create({
          data: { patientId, userId: actor?.userId || null, patientSessionId: actor?.patientSessionId || null }
        });
      }
      await tx.message.create({ data: { conversationId: conv.id, senderType: SenderType.USER, messageText: text } });
      await tx.message.create({
        data: {
          conversationId: conv.id,
          senderType: SenderType.COMPANION,
          messageText: n.reply,
          relatedMemoryId: n.supportingMemoryId,
          retrievalScore: null
        }
      });
      return conv;
    });

    const serialized = n.memories.slice(0, 6).map((m) => this.serializeMemory(m));

    return {
      conversationId: conversation.id,
      reply: n.reply,
      memoryCard: serialized[0] || null,
      suggestedMemories: serialized,
      suggestedPrompts: [
        'Tell me more about my family',
        'Tell me about my childhood',
        'Tell me my life story'
      ],
      suggestedRoutine: [],
      retrieval: {
        supportingMemoryId: n.supportingMemoryId,
        score: null,
        ...embeddingService.metadata
      },
      answerSource: n.answerSource,
      // The narration path returns the full list of memory ids it narrated from.
      usedMemoryIds: n.usedMemoryIds,
      grounding: {
        source: n.answerSource,
        mode: 'narration',
        scope: n.scopeLabel,
        usedVerifiedMemory: n.usedMemoryIds.length > 0,
        supportingMemoryId: n.supportingMemoryId,
        usedMemoryIds: n.usedMemoryIds,
        llm: n.llm
      },
      explanation:
        n.answerSource === 'fallback'
          ? 'No verified memory for this part of the life story; returned the safe fallback without generating anything.'
          : n.answerSource === 'llm'
            ? `Life-story narration of ${n.scopeLabel}, phrased by the ${n.llm?.provider} LLM strictly from verified memories (chronological, no invention).`
            : `Deterministic life-story narration of ${n.scopeLabel}, built only from verified memories in chronological order.`
    };
  }
}

export const companionService = new CompanionService();
