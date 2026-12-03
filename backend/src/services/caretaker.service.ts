/**
 * Caretaker conversation layer for the patient companion.
 *
 * The companion is not only a memory lookup: the patient can talk about how they
 * feel, say hello, ask for a story or a song. This module classifies a message
 * and produces a caring reply WITHOUT ever touching personal history:
 *
 *  1. SAFETY first — pain, falls, breathing trouble, emergencies or deep sadness
 *     get a FIXED reply telling them to alert their caregiver/doctor. Never the LLM.
 *  2. COMMANDS — "story suna do" -> open storybook, "gaana chalao" -> play music,
 *     "family ko call karo" -> family contact. Fixed replies + an `action`.
 *  3. SMALL TALK — greetings, feelings, tiredness, jokes... A remote LLM (when one
 *     is configured) may chat using the conversation history, but it is told it
 *     knows NOTHING about the patient's past, and a guard discards any reply that
 *     names a family member the patient did not mention. Otherwise fixed templates.
 *
 * Questions about the past still go through verified-memory retrieval in
 * CompanionService, unchanged: no verified memory -> the exact safe fallback and
 * the LLM is not called (core rule 3).
 */
import { env } from '../config/env.js';
import { getLlmProvider } from './llm/index.js';
import type { LlmMessage } from './llm/types.js';

export type ChatLanguage = 'en' | 'hi' | 'hinglish';
export type SafetyLevel = 'urgent' | 'concern';
export type CompanionAction = 'open_storybook' | 'play_music' | 'contact_family';
export type SmallTalkKind =
  | 'greeting'
  | 'how_are_you'
  | 'lonely'
  | 'sad'
  | 'tired'
  | 'hungry'
  | 'bored'
  | 'thanks'
  | 'joke'
  | 'happy'
  | 'default';

// ---------------------------------------------------------------------------
// Language
// ---------------------------------------------------------------------------
const HINGLISH_MARKERS =
  /\b(hai|hain|kya|kaise|kaisa|kaisi|mujhe|mujhko|mera|meri|mere|aap|aapka|tum|tumhara|nahi|nahin|haan|accha|achha|acha|theek|thik|bahut|kuch|karo|kar|chalao|chala|bajao|suna|sunao|sunado|dena|gaana|gana|kahani|kahaani|akela|akeli|udaas|udas|dukhi|dard|paani|pani|khana|neend|yaad|raha|rahi|rahe|lag|lagta|lagti|ji|shukriya|dhanyavad|bhookh|bhook|pyaas|thaka|thak|kab|kahan|kaun|beta|beti|bachao|madad|saans|gir|khoon|chakkar|ghabrahat|darr|dar)\b/i;

export function detectLanguage(text: string): ChatLanguage {
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  return HINGLISH_MARKERS.test(text) ? 'hinglish' : 'en';
}

// ---------------------------------------------------------------------------
// Safety (checked before anything else)
// ---------------------------------------------------------------------------
const URGENT = [
  /chest pain|heart attack|stroke|can'?t breathe|cannot breathe|trouble breathing|short of breath|not breathing/i,
  /\b(i|he|she)\s+(fell|have fallen|has fallen)\b(?!\s+(in love|asleep|for))|\bfell down\b|\bfallen down\b/i,
  /bleeding|lot of blood|unconscious|fainted|passed out|ambulance|\bemergency\b|call (a |the )?doctor|^\s*(please\s+)?help( me)?[\s!.]*$|please help me|someone help/i,
  /suicid|kill myself|want to die|end my life|don'?t want to live/i,
  /seene (me|mein) dard|chhati (me|mein) dard|saans (nahi|nahin|lene|ruk|phool)|gir (gaya|gayi|gai|pada|padi)|khoon (nikal|beh)|behosh|bachao|madad karo|marna chahta|marna chahti|mar jaana|jeena nahi|khud ko khatam/i,
  /सीने में दर्द|सांस नहीं|साँस नहीं|सांस लेने|गिर गया|गिर गई|गिर पड़|खून|बेहोश|बचाओ|मदद करो|मरना चाह|जीना नहीं/
];
const CONCERN = [
  /\b(pain|hurts|hurting|ache|aching)\b|dizzy|fever|vomit|very sad|so sad|really sad|depressed|hopeless|crying|scared|frightened|terrified|i'?m lost|where am i|confused/i,
  /\bdard\b|chakkar|bukhar|ulti|bahut udaas|bahut udas|bahut dukhi|ro (raha|rahi)|darr lag|dar lag|ghabrahat|main kahan hoon|kahan hoon main/i,
  /दर्द|चक्कर|बुखार|उल्टी|बहुत उदास|बहुत दुखी|रो रहा|रो रही|डर लग|घबराहट|मैं कहाँ हूँ/
];

export function detectSafety(text: string): SafetyLevel | null {
  if (URGENT.some((r) => r.test(text))) return 'urgent';
  if (CONCERN.some((r) => r.test(text))) return 'concern';
  return null;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
const COMMANDS: Array<{ action: CompanionAction; pattern: RegExp }> = [
  {
    action: 'open_storybook',
    pattern:
      /\b(tell|read|play) me (a |the |my )?(story|storybook)|\bread (a |the |my )?(story|storybook)|\bopen (my |the )?(story ?book|book)\b|\bstory ?book\b|\bstory sun|kahani|kahaani|kahaniyan|कहानी|किताब/i
  },
  {
    action: 'play_music',
    pattern:
      /\bplay (some |a |my |the )?(music|song|songs|melody|melodies)\b|\b(put on|turn on|start) (some |the )?music\b|\bi want (to hear )?(some )?music\b|\b(gaana|gana|gaane|gane|music|song|sangeet|bhajan) (chala|chalao|baja|bajao|laga|lagao|suna|sunao|play)|गाना|संगीत|भजन/i
  },
  {
    action: 'contact_family',
    pattern:
      /\b(call|phone|ring|contact|talk to|speak to) (my )?(son|daughter|wife|husband|family|caregiver|grandson|granddaughter|children|kids)\b|family ko (call|phone|fone)|(beta|beti|bete|bachchon|bachon|ghar) (ko|se) (call|phone|fone|baat)|baat (karni|karna) hai|फ़ोन|फोन करो|बात करनी/i
  }
];

export function detectCommand(text: string): CompanionAction | null {
  return COMMANDS.find((c) => c.pattern.test(text))?.action ?? null;
}

// ---------------------------------------------------------------------------
// Small talk & memory questions
// ---------------------------------------------------------------------------
const SMALL_TALK: Array<{ kind: SmallTalkKind; pattern: RegExp }> = [
  { kind: 'how_are_you', pattern: /how are you|how're you|how do you do|kaise ho|kaisi ho|kaisa hai|aap kaise|क्या हाल|कैसे हो|कैसी हो/i },
  { kind: 'thanks', pattern: /\b(thank|thanks|thank you|shukriya|dhanyavad|dhanyawad)\b|धन्यवाद|शुक्रिया/i },
  { kind: 'joke', pattern: /\bjoke\b|make me laugh|funny|chutkula|hasao|hansao|मज़ाक|चुटकुला/i },
  { kind: 'lonely', pattern: /\blonely\b|\balone\b|nobody (is )?here|akela|akeli|अकेला|अकेली/i },
  { kind: 'sad', pattern: /\b(sad|upset|unhappy|low|miss (them|everyone|home))\b|udaas|udas|dukhi|mann nahi|उदास|दुखी/i },
  { kind: 'tired', pattern: /\btired\b|sleepy|can'?t sleep|neend|thak gaya|thak gayi|thaka|thaki|थक|नींद/i },
  { kind: 'hungry', pattern: /\bhungry|thirsty|bhookh|bhook|pyaas|paani|pani chahiye|भूख|प्यास|पानी/i },
  { kind: 'bored', pattern: /\bbored\b|boring|nothing to do|bore ho|kuch karne ko nahi|बोर/i },
  { kind: 'happy', pattern: /\b(happy|great|wonderful|good day|feeling good|i'?m good|i am good|i'?m fine|i am fine)\b|khush|accha lag|achha lag|mazaa|मज़ा|खुश/i },
  {
    kind: 'greeting',
    pattern: /^\s*(hi+|hello+|hey|hiya|namaste|namaskar|pranam|ram ram|good (morning|afternoon|evening|night)|suprabhat|नमस्ते|नमस्कार|प्रणाम|सुप्रभात)\b/i
  }
];

export function detectSmallTalk(text: string): SmallTalkKind | null {
  return SMALL_TALK.find((s) => s.pattern.test(text))?.kind ?? null;
}

/** Is this asking about the patient's own past/family? Those must stay memory-grounded. */
export function isMemoryQuestion(text: string): boolean {
  return /\b(remember|recall|tell me about|who (is|was|were)|where (did|was|were|is)|when (did|was|were)|what happened|did i|was i|were we|have i|my (wife|husband|son|daughter|mother|father|mom|dad|amma|appa|brother|sister|grandson|granddaughter|childhood|wedding|school|college|job|house|home|family|friend))\b|yaad (hai|h|karo|kar|dila)|kab (hua|tha|thi|the)|kahan (tha|thi|the|gaye|gayi)|kaun (tha|thi|hai|hain)|mer(a|i|e) (pita|papa|maa|amma|beta|beti|bachpan|shaadi|school|ghar|dost|bhai|behen|patni|pati)|याद|कौन था|कब हुआ|मेरी शादी|मेरा बचपन/i.test(
    text
  );
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------
type Lines = Record<ChatLanguage, string>;

export function safetyReply(level: SafetyLevel, firstName: string, lang: ChatLanguage): string {
  const urgent: Lines = {
    en: `${firstName}, this sounds important. Please call your caregiver or a doctor right now, or press your emergency button. If you can, sit down safely and stay where you are. You are not alone — help is coming.`,
    hinglish: `${firstName} ji, yeh zaroori lag raha hai. Abhi turant apne caregiver ya doctor ko bulaiye, ya emergency button dabaiye. Ho sake toh aaraam se baith jaiye aur wahin rahiye. Aap akele nahi hain — madad aa rahi hai.`,
    hi: `${firstName} जी, यह ज़रूरी लग रहा है। कृपया अभी तुरंत अपने केयरगिवर या डॉक्टर को बुलाइए, या इमरजेंसी बटन दबाइए। हो सके तो आराम से बैठ जाइए और वहीं रहिए। आप अकेले नहीं हैं — मदद आ रही है।`
  };
  const concern: Lines = {
    en: `I'm sorry you're feeling this way, ${firstName}. Please let your caregiver know right away so they can help you. Shall I sit with you while you wait? We could listen to some soft music.`,
    hinglish: `Mujhe afsos hai ki aap aisa mehsoos kar rahe hain, ${firstName} ji. Kripya abhi apne caregiver ko bataiye taaki woh aapki madad kar sakein. Tab tak main aapke saath hoon — kya hum halka sa gaana sunein?`,
    hi: `मुझे अफ़सोस है कि आप ऐसा महसूस कर रहे हैं, ${firstName} जी। कृपया अभी अपने केयरगिवर को बताइए ताकि वे आपकी मदद कर सकें। तब तक मैं आपके साथ हूँ — क्या हम हल्का सा गाना सुनें?`
  };
  return (level === 'urgent' ? urgent : concern)[lang];
}

export function commandReply(action: CompanionAction, firstName: string, lang: ChatLanguage): string {
  const replies: Record<CompanionAction, Lines> = {
    open_storybook: {
      en: `Of course, ${firstName}. Let's open your storybook — I'll read it to you and turn the pages.`,
      hinglish: `Zaroor, ${firstName} ji. Chaliye aapki kahani ki kitaab kholte hain — main padh kar sunaungi aur panne khud palatenge.`,
      hi: `ज़रूर, ${firstName} जी। चलिए आपकी कहानी की किताब खोलते हैं — मैं पढ़कर सुनाऊँगी और पन्ने खुद पलटेंगे।`
    },
    play_music: {
      en: `Here's some gentle music for you, ${firstName}. Relax and enjoy.`,
      hinglish: `Yeh lijiye, aapke liye ek pyaara sa gaana, ${firstName} ji. Aaraam se suniye.`,
      hi: `यह लीजिए, आपके लिए एक प्यारा सा गाना, ${firstName} जी। आराम से सुनिए।`
    },
    contact_family: {
      en: `That's a lovely idea, ${firstName}. Let me show you your family — your caregiver can help you make the call.`,
      hinglish: `Bahut achha khayal hai, ${firstName} ji. Main aapko aapka parivaar dikhati hoon — call karne mein aapke caregiver madad kar denge.`,
      hi: `बहुत अच्छा ख़याल है, ${firstName} जी। मैं आपको आपका परिवार दिखाती हूँ — कॉल करने में आपके केयरगिवर मदद कर देंगे।`
    }
  };
  return replies[action][lang];
}

const JOKES: Lines[] = [
  {
    en: 'Why did the tomato blush? Because it saw the salad dressing!',
    hinglish: 'Teacher ne pucha, "Sabse zyada barf kahan girti hai?" Bachcha bola, "Fridge mein, sir!"',
    hi: 'टीचर ने पूछा, "सबसे ज़्यादा बर्फ़ कहाँ गिरती है?" बच्चा बोला, "फ्रिज में, सर!"'
  },
  {
    en: 'What did the big flower say to the little flower? "Hi, bud!"',
    hinglish: 'Mosquito ne doosre mosquito se kaha, "Chalo aaj party karte hain — maine ek shaadi ka pata dhoondh liya hai!"',
    hi: 'एक मच्छर ने दूसरे से कहा, "चलो आज पार्टी करते हैं — मैंने एक शादी का पता ढूँढ लिया है!"'
  }
];

export function smallTalkReply(kind: SmallTalkKind, firstName: string, lang: ChatLanguage, seed = 0): string {
  const t: Record<Exclude<SmallTalkKind, 'joke'>, Lines> = {
    greeting: {
      en: `Hello ${firstName}! It's so nice to talk with you. How are you feeling today?`,
      hinglish: `Namaste ${firstName} ji! Aapse baat karke bahut achha laga. Aaj aap kaisa mehsoos kar rahe hain?`,
      hi: `नमस्ते ${firstName} जी! आपसे बात करके बहुत अच्छा लगा। आज आप कैसा महसूस कर रहे हैं?`
    },
    how_are_you: {
      en: `I'm well, thank you for asking, ${firstName}. And how are you? Have you had some water today?`,
      hinglish: `Main theek hoon, poochne ke liye shukriya, ${firstName} ji. Aap bataiye, aap kaise hain? Aaj paani piya?`,
      hi: `मैं ठीक हूँ, पूछने के लिए शुक्रिया, ${firstName} जी। आप बताइए, आप कैसे हैं? आज पानी पिया?`
    },
    lonely: {
      en: `I'm right here with you, ${firstName}. You're not alone. Would you like to look at your storybook together, listen to a song, or talk to your family?`,
      hinglish: `Main aapke saath hoon, ${firstName} ji. Aap akele nahi hain. Kya hum saath mein kahani sunein, koi gaana sunein, ya parivaar se baat karein?`,
      hi: `मैं आपके साथ हूँ, ${firstName} जी। आप अकेले नहीं हैं। क्या हम साथ में कहानी सुनें, कोई गाना सुनें, या परिवार से बात करें?`
    },
    sad: {
      en: `I hear you, ${firstName}, and it's okay to feel this way. I'm here. Would some soft music or a gentle story help? If the feeling stays, please tell your caregiver.`,
      hinglish: `Main samajh sakti hoon, ${firstName} ji, aisa mehsoos karna theek hai. Main yahin hoon. Kya halka sa gaana ya ek pyaari kahani madad karegi? Agar mann zyada bhaari ho, toh apne caregiver ko zaroor bataiye.`,
      hi: `मैं समझ सकती हूँ, ${firstName} जी, ऐसा महसूस करना ठीक है। मैं यहीं हूँ। क्या हल्का सा गाना या एक प्यारी कहानी मदद करेगी? अगर मन ज़्यादा भारी हो, तो अपने केयरगिवर को ज़रूर बताइए।`
    },
    tired: {
      en: `It sounds like a good time to rest, ${firstName}. Sit somewhere comfortable and have a few sips of water. Shall I play something soft?`,
      hinglish: `Lagta hai thoda aaraam karne ka waqt hai, ${firstName} ji. Aaraam se baith jaiye aur thoda paani pee lijiye. Kya main koi halka gaana chalaun?`,
      hi: `लगता है थोड़ा आराम करने का वक़्त है, ${firstName} जी। आराम से बैठ जाइए और थोड़ा पानी पी लीजिए। क्या मैं कोई हल्का गाना चलाऊँ?`
    },
    hungry: {
      en: `Let's take care of that, ${firstName}. Please ask your caregiver for a glass of water or a snack. Eating and drinking well keeps you strong.`,
      hinglish: `Chaliye iska dhyaan rakhte hain, ${firstName} ji. Apne caregiver se ek glass paani ya kuch halka khaane ko maangiye. Achha khaana-peena aapko taakat deta hai.`,
      hi: `चलिए इसका ध्यान रखते हैं, ${firstName} जी। अपने केयरगिवर से एक गिलास पानी या कुछ हल्का खाने को माँगिए। अच्छा खाना-पीना आपको ताक़त देता है।`
    },
    bored: {
      en: `Let's find something nice to do, ${firstName}! We could read a storybook, listen to music, or do a gentle puzzle.`,
      hinglish: `Chaliye kuch achha karte hain, ${firstName} ji! Hum kahani padh sakte hain, gaana sun sakte hain, ya ek aasaan sa puzzle kar sakte hain.`,
      hi: `चलिए कुछ अच्छा करते हैं, ${firstName} जी! हम कहानी पढ़ सकते हैं, गाना सुन सकते हैं, या एक आसान सा पज़ल कर सकते हैं।`
    },
    thanks: {
      en: `You're very welcome, ${firstName}. I'm always happy to be with you.`,
      hinglish: `Aapka swagat hai, ${firstName} ji. Aapke saath rehna mujhe hamesha achha lagta hai.`,
      hi: `आपका स्वागत है, ${firstName} जी। आपके साथ रहना मुझे हमेशा अच्छा लगता है।`
    },
    happy: {
      en: `That makes me so happy to hear, ${firstName}! Would you like to keep the good mood going with a song?`,
      hinglish: `Yeh sunkar mujhe bahut khushi hui, ${firstName} ji! Kya is achhe mood mein ek gaana sunein?`,
      hi: `यह सुनकर मुझे बहुत ख़ुशी हुई, ${firstName} जी! क्या इस अच्छे मूड में एक गाना सुनें?`
    },
    default: {
      en: `I'm listening, ${firstName}. You can tell me anything. Would you like a story, some music, or to talk to your family?`,
      hinglish: `Main sun rahi hoon, ${firstName} ji. Aap mujhse kuch bhi keh sakte hain. Kya aap kahani sunna chahenge, gaana, ya parivaar se baat?`,
      hi: `मैं सुन रही हूँ, ${firstName} जी। आप मुझसे कुछ भी कह सकते हैं। क्या आप कहानी सुनना चाहेंगे, गाना, या परिवार से बात?`
    }
  };
  if (kind === 'joke') {
    const joke = JOKES[Math.abs(seed) % JOKES.length][lang];
    const tail: Lines = { en: ' Did that make you smile?', hinglish: ' Hansi aayi?', hi: ' हँसी आई?' };
    return `${joke}${tail[lang]}`;
  }
  return t[kind][lang];
}

export function suggestedPromptsFor(lang: ChatLanguage): string[] {
  if (lang === 'en') return ['Tell me a story', 'Play some music', 'How are you?'];
  if (lang === 'hi') return ['कहानी सुनाओ', 'गाना चलाओ', 'आप कैसे हो?'];
  return ['Kahani suna do', 'Gaana chalao', 'Aap kaise ho?'];
}

// ---------------------------------------------------------------------------
// Optional LLM small talk (remote providers only)
// ---------------------------------------------------------------------------
export const CARETAKER_SYSTEM_PROMPT = [
  'Tum ek pyaar bhare, sabr wale caretaker ho. Patient se unki bhasha (Hindi/English/Hinglish)',
  'mein, chhote aur saral wakyon mein baat karo. Unki feelings sunke acknowledge karo, haal poochho,',
  'yaad dilao (dawa, paani, aaram), aur zarurat ho toh story sunane, gaana chalane ya family ko',
  'contact karne ka suggestion do. Kabhi medical diagnosis mat do. Agar patient dard, emergency ya',
  'bahut udaasi ke sanket de, toh turant caregiver/doctor ko alert karne ko kaho.',
  '',
  'ABSOLUTE RULES (these override everything):',
  '1. You know NOTHING about the patient\'s life history. NEVER state, guess or invent any fact',
  '   about their past, family members, names, places, dates, relationships or events.',
  '2. If they ask about their past or their family, say kindly that you will look in their family',
  '   storybook, and suggest asking a family member. Do not answer from imagination.',
  '3. Never give a diagnosis, medicine names or doses. For health worries, ask them to tell their',
  '   caregiver or doctor.',
  '4. Reply in the SAME language and script the patient used. 1 to 3 short, warm sentences.',
  '5. Never correct, test or quiz the patient.'
].join('\n');

export interface CaretakerLlmReply {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
}

/**
 * Small-talk reply from a REMOTE LLM using the recent conversation. Returns null
 * (caller uses a fixed template) when no remote provider is configured, on any
 * error, or when the reply mentions a family name the patient did not say.
 */
export async function generateCaretakerReply(input: {
  firstName: string;
  message: string;
  history: LlmMessage[];
  knownNames: string[];
}): Promise<CaretakerLlmReply | null> {
  const provider = getLlmProvider();
  // The offline mock provider only rephrases grounded facts; it is not a chat model.
  if (!provider || provider.name === 'mock') return null;
  try {
    const result = await provider.generate({
      messages: [
        { role: 'system', content: CARETAKER_SYSTEM_PROMPT },
        { role: 'system', content: `The patient's first name is ${input.firstName}.` },
        ...input.history.slice(-12),
        { role: 'user', content: input.message }
      ],
      maxTokens: Math.min((env as any).LLM_MAX_TOKENS || 320, 400),
      temperature: 0.6,
      timeoutMs: (env as any).LLM_TIMEOUT_MS || 8000
    });
    const text = result.text?.trim();
    if (!text) return null;
    if (mentionsUnsaidName(text, input.message, input.knownNames, input.firstName)) return null;
    return { text, provider: result.provider, model: result.model, latencyMs: result.latencyMs };
  } catch {
    return null;
  }
}

/** Guard: true if the reply names a known family member the patient didn't mention. */
export function mentionsUnsaidName(reply: string, message: string, knownNames: string[], firstName: string): boolean {
  const said = message.toLowerCase();
  return knownNames.some((full) => {
    return full
      .split(/\s+/)
      .filter((part) => part.length >= 3 && part.toLowerCase() !== firstName.toLowerCase())
      .some((part) => {
        const re = new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        return re.test(reply) && !said.includes(part.toLowerCase());
      });
  });
}
