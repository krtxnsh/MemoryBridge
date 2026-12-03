import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useApp } from '../../store/AppContext';
import { conversationService, speechService, voiceService } from '../../services';
import { companionApi } from '../../api/client';
import { audioManager } from '../../services/audioManager';
import { MascotMira } from '../../components/common/MascotMira';
import { 
  ArrowLeft, 
  Mic, 
  MicOff, 
  Send, 
  Volume2, 
  VolumeX, 
  BookOpen, 
  MapPin, 
  Calendar,
  AlertTriangle,
  Languages,
  Phone
} from 'lucide-react';
import { ChatMessage } from '../../types';
import { SafeImage } from '../../components/common/SafeImage';

/** Offline/local mode: understand the same chat commands as the backend. */
function localCommand(text: string): ChatMessage['action'] {
  if (/\b(tell|read) me (a |the )?story|story ?book|story sun|kahani|kahaani|कहानी/i.test(text)) return 'open_storybook';
  if (/\bplay (some |a )?(music|song)|(gaana|gana|music|song) (chala|chalao|bajao|sunao)|गाना/i.test(text)) return 'play_music';
  if (/\b(call|phone) (my )?(son|daughter|family|wife)|family ko (call|phone)|(beta|beti) ko (call|phone)/i.test(text)) return 'contact_family';
  return null;
}

export const PatientCompanion: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialPrompt = searchParams.get('prompt');

  const { memories, people, patientName, voiceEnabled, activePatientId, songs } = useApp();

  // Microphone language (no global language toggle exists, so voice input gets its own).
  const [micLang, setMicLang] = useState<'en-IN' | 'hi-IN'>(() => {
    try {
      return localStorage.getItem('mb_mic_lang') === 'hi-IN' ? 'hi-IN' : 'en-IN';
    } catch {
      return 'en-IN';
    }
  });
  const toggleMicLang = () => {
    const next = micLang === 'en-IN' ? 'hi-IN' : 'en-IN';
    setMicLang(next);
    try {
      localStorage.setItem('mb_mic_lang', next);
    } catch {
      /* keep in memory only */
    }
  };
  // Shown when the patient signals pain, an emergency or deep sadness.
  const [alert, setAlert] = useState<ChatMessage['escalation']>(null);

  const speakLang = (msg: Pick<ChatMessage, 'language'>) => (msg.language === 'hi' ? 'hi-IN' : 'en-IN');

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-1',
      sender: 'companion',
      text: `Hello ${patientName}! Would you like to revisit a beautiful memory together today?`,
      timestamp: 'Just now',
      suggestedPrompts: [
        'Aap kaise ho?',
        'Kahani suna do',
        'Gaana chalao',
        'Tell me about my childhood',
        'What happened on my wedding day?'
      ]
    }
  ]);

  const [inputText, setInputText] = useState<string>('');
  const [isListening, setIsListening] = useState<boolean>(false);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [isThinking, setIsThinking] = useState<boolean>(false);
  const [voiceNotice, setVoiceNotice] = useState<string>('');
  // Heard-but-not-yet-sent voice transcript. We never auto-submit speech: the
  // patient confirms it first, so a mis-heard question is never asked for them.
  const [pendingTranscript, setPendingTranscript] = useState<string | null>(null);

  const chatBottomRef = useRef<HTMLDivElement>(null);
  const initialPromptHandledRef = useRef(false);

  // Auto-scroll to latest message
  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isThinking]);

  const handleUserSubmit = useCallback(async (queryText: string) => {
    const text = queryText.trim();
    if (!text) return;

    // 1. Add user message
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      sender: 'user',
      text,
      timestamp: 'Just now'
    };

    setMessages(prev => [...prev, userMsg]);
    setInputText('');
    setPendingTranscript(null);
    setIsThinking(true);

    // Stop ongoing speech
    speechService.stop();
    setIsSpeaking(false);

    try {
      // 2. Call backend companion API with tablet session token & dementia safety checks
      let companionMsg: ChatMessage;

      if (activePatientId) {
        try {
          companionMsg = await companionApi.sendMessage(activePatientId, text);
        } catch {
          // Fallback to local rule engine if offline
          const aiResult = conversationService.respond(text, memories, people, patientName);
          companionMsg = {
            id: `ai-${Date.now()}`,
            sender: 'companion',
            text: aiResult.text,
            timestamp: 'Just now',
            memoryCard: aiResult.memoryCard,
            suggestedPrompts: aiResult.suggestedPrompts
          };
        }
      } else {
        const aiResult = conversationService.respond(text, memories, people, patientName);
        companionMsg = {
          id: `ai-${Date.now()}`,
          sender: 'companion',
          text: aiResult.text,
          timestamp: 'Just now',
          memoryCard: aiResult.memoryCard,
          suggestedPrompts: aiResult.suggestedPrompts
        };
      }

      // Offline (local) mode understands the same chat commands.
      if (!companionMsg.action) companionMsg.action = localCommand(text);

      setMessages(prev => [...prev, companionMsg]);
      if (companionMsg.escalation) setAlert(companionMsg.escalation);

      // Carry out a chat command once Mira has said her reply.
      const act = () => {
        if (companionMsg.action === 'open_storybook') {
          navigate('/patient/storybook');
        } else if (companionMsg.action === 'play_music') {
          const song = songs[0];
          if (song) void audioManager.playTrack(song);
        } else if (companionMsg.action === 'contact_family') {
          navigate('/patient/family');
        }
      };

      // Auto-speak if voice is enabled (in the patient's language)
      if (voiceEnabled) {
        setIsSpeaking(true);
        speechService.speak(
          companionMsg.text,
          () => {
            setIsSpeaking(false);
            act();
          },
          { lang: speakLang(companionMsg) }
        );
      } else if (companionMsg.action) {
        window.setTimeout(act, 1200);
      }
    } catch (err) {
      console.warn('Companion response error', err);
      setMessages(prev => [...prev, {
        id: `error-${Date.now()}`,
        sender: 'companion',
        text: 'I could not reach the family storybook just now. Please try again in a moment.',
        timestamp: 'Just now'
      }]);
    } finally {
      setIsThinking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePatientId, memories, patientName, people, voiceEnabled, songs, navigate]);

  // Handle a passed prompt exactly once, including under React Strict Mode.
  useEffect(() => {
    if (initialPrompt && !initialPromptHandledRef.current) {
      initialPromptHandledRef.current = true;
      void handleUserSubmit(initialPrompt);
    }
  }, [handleUserSubmit, initialPrompt]);

  const handleMicToggle = () => {
    if (isListening) {
      voiceService.stopListening();
      setIsListening(false);
    } else {
      setVoiceNotice('Listening to your voice...');
      setIsListening(true);
      voiceService.startListening(
        (transcript) => {
          setIsListening(false);
          setVoiceNotice('');
          // Do NOT submit automatically. Show the transcript and let the
          // patient confirm it first.
          setInputText(transcript);
          setPendingTranscript(transcript);
        },
        (errorMsg) => {
          setIsListening(false);
          setVoiceNotice(errorMsg);
          setTimeout(() => setVoiceNotice(''), 4000);
        },
        micLang
      );
    }
  };

  const handlePlayVoice = (msg: ChatMessage) => {
    if (isSpeaking) {
      speechService.stop();
      setIsSpeaking(false);
    } else {
      setIsSpeaking(true);
      speechService.speak(msg.text, () => setIsSpeaking(false), { lang: speakLang(msg) });
    }
  };

  return (
    <div className="flex flex-col gap-4 max-w-5xl mx-auto w-full h-full flex-1 animate-fadeIn pb-4">
      {/* Top Header */}
      <div className="flex items-center justify-between gap-4">
        <button
          onClick={() => {
            speechService.stop();
            navigate('/patient');
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-warm-sand hover:border-primary shadow-soft text-ink-primary font-semibold transition-all hover:scale-105 active:scale-95"
        >
          <ArrowLeft className="w-5 h-5 text-primary" />
          <span>Back to Home</span>
        </button>

        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full bg-[#327A55] animate-ping" />
          <span className="font-serif text-lg font-bold text-ink-primary">
            Talking with Mira · MemoryBridge Companion
          </span>
        </div>
      </div>

      {alert && (
        <div
          role="alert"
          className={`rounded-3xl border-3 p-5 flex flex-col sm:flex-row sm:items-center gap-4 shadow-soft ${
            alert.level === 'urgent' ? 'bg-red-50 border-red-400 text-red-900' : 'bg-amber-50 border-amber-400 text-amber-900'
          }`}
        >
          <AlertTriangle className="w-10 h-10 shrink-0" aria-hidden="true" />
          <div className="flex-1">
            <p className="font-serif text-2xl font-bold">
              {alert.level === 'urgent' ? 'Please call your caregiver or doctor now' : 'Please let your caregiver know'}
            </p>
            <p className="text-lg mt-1">
              {alert.level === 'urgent'
                ? 'If you can, sit down safely and stay where you are. Help is on the way.'
                : 'They can help you feel better. Mira is right here with you.'}
            </p>
          </div>
          <div className="flex gap-3 flex-wrap">
            <button
              onClick={() => navigate('/patient/family')}
              className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-bold text-lg"
            >
              <Phone className="w-5 h-5" /> My family
            </button>
            <button
              onClick={() => setAlert(null)}
              className="px-5 py-3.5 rounded-2xl bg-white border-2 border-current font-bold text-lg"
            >
              I'm okay now
            </button>
          </div>
        </div>
      )}

      {/* Main Conversation Container (Sofia reference image 4 layout) */}
      <div className="flex-1 bg-gradient-to-br from-[#FFFDF9] via-[#FFF9F3] to-[#F5ECE1] rounded-3xl border-3 border-warm-sand shadow-soft-lg p-4 sm:p-6 flex flex-col justify-between overflow-hidden">
        
        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto space-y-6 pr-2 no-scrollbar">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
            >
              {msg.sender === 'companion' ? (
                <div className="flex items-start gap-3 sm:gap-4 max-w-3xl w-full">
                  {/* Mira Mascot Avatar */}
                  <div className="shrink-0 mt-1">
                    <MascotMira
                      state={isSpeaking ? 'speaking' : isListening ? 'listening' : 'idle'}
                      size="sm"
                    />
                  </div>

                  {/* Speech Card */}
                  <div className="flex-1 bg-white rounded-3xl p-5 sm:p-6 shadow-soft border-2 border-warm-peach">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-primary-text">
                        Mira Companion
                      </span>
                      <button
                        onClick={() => handlePlayVoice(msg)}
                        className="p-1.5 rounded-xl hover:bg-warm-peach text-ink-secondary hover:text-primary transition-colors"
                        title="Read message aloud"
                        aria-label="Read message aloud"
                      >
                        {isSpeaking ? <VolumeX className="w-4 h-4 text-primary" /> : <Volume2 className="w-4 h-4" />}
                      </button>
                    </div>

                    <p className="font-serif text-lg sm:text-xl text-ink-primary leading-relaxed">
                      {msg.text}
                    </p>

                    {/* Verified Memory Spotlight Card Attachment (Sofia reference photo card) */}
                    {msg.memoryCard && (
                      <div className="mt-4 pt-4 border-t border-warm-sand bg-warm-cream/50 rounded-2xl p-4 flex flex-col sm:flex-row gap-4 items-center">
                        {msg.memoryCard.media[0]?.url && (
                          <div className="w-full sm:w-44 aspect-[4/3] rounded-xl overflow-hidden bg-white shadow-soft shrink-0 border border-white">
                            <SafeImage
                              src={msg.memoryCard.media[0].url}
                              alt={msg.memoryCard.title}
                              className="w-full h-full object-cover"
                            />
                          </div>
                        )}
                        <div className="flex-1">
                          <div className="flex items-center gap-2 text-xs font-semibold text-ink-secondary">
                            <Calendar className="w-3.5 h-3.5 text-primary" />
                            <span>{msg.memoryCard.dateStr}</span>
                            <span>·</span>
                            <MapPin className="w-3.5 h-3.5 text-primary" />
                            <span>{msg.memoryCard.location}</span>
                          </div>
                          <h4 className="font-serif text-lg font-bold text-ink-primary mt-1">
                            {msg.memoryCard.title}
                          </h4>
                          <p className="text-xs sm:text-sm text-ink-secondary mt-1 line-clamp-2">
                            {msg.memoryCard.story}
                          </p>

                          <button
                            onClick={() => navigate(`/patient/memories?album=${msg.memoryCard?.albumId}`)}
                            className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary text-white text-xs font-semibold shadow-soft hover:scale-105 active:scale-95 transition-transform"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>Explore this memory in storybook →</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Suggested Follow-up Prompts */}
                    {msg.suggestedPrompts && msg.suggestedPrompts.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-warm-sand flex flex-wrap gap-2">
                        {msg.suggestedPrompts.map((prompt, i) => (
                          <button
                            key={i}
                            onClick={() => handleUserSubmit(prompt)}
                            className="px-4 py-2.5 min-h-[44px] rounded-xl bg-warm-cream hover:bg-warm-peach text-ink-primary font-semibold text-sm sm:text-base border border-warm-sand transition-all hover:scale-105 active:scale-95"
                          >
                            {prompt}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* User speech bubble */
                <div className="bg-primary text-white rounded-3xl rounded-tr-sm px-5 py-3.5 max-w-lg shadow-soft font-medium text-base sm:text-lg">
                  {msg.text}
                </div>
              )}
            </div>
          ))}

          {/* Thinking / listening animation indicator */}
          {isThinking && (
            <div className="flex items-center gap-3">
              <MascotMira state="thinking" size="sm" />
              <div className="bg-white rounded-2xl px-4 py-3 shadow-soft border border-warm-sand flex items-center gap-2">
                <span className="text-sm text-ink-secondary font-medium">Mira is listening and thinking...</span>
                <span className="w-2 h-2 rounded-full bg-primary animate-ping" />
              </div>
            </div>
          )}

          <div ref={chatBottomRef} />
        </div>

        {/* Voice Feedback Notice */}
        {voiceNotice && (
          <div className="mb-2 px-3 py-1.5 rounded-xl bg-warm-yellow text-amber-900 border border-amber-300 text-xs font-semibold text-center">
            {voiceNotice}
          </div>
        )}

        {/* Transcript confirmation — the patient confirms before the question is asked */}
        {pendingTranscript && (
          <div className="mb-3 p-4 rounded-2xl bg-white border-2 border-primary-200 shadow-soft">
            <p className="text-sm font-semibold text-ink-secondary">I heard you say:</p>
            <p className="font-serif text-xl text-ink-primary mt-1">“{pendingTranscript}”</p>
            <p className="text-sm text-ink-secondary mt-1">Is that right? You can also edit it below.</p>
            <div className="flex flex-wrap items-center gap-3 mt-3">
              <button
                onClick={() => handleUserSubmit(pendingTranscript)}
                disabled={isThinking}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-primary hover:bg-primary-hover text-white font-bold shadow-soft hover:scale-105 active:scale-95 transition-transform disabled:opacity-50 min-h-[56px]"
              >
                <Send className="w-5 h-5" />
                <span>Yes, ask this</span>
              </button>
              <button
                onClick={() => {
                  setPendingTranscript(null);
                  setInputText('');
                  handleMicToggle();
                }}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white border-2 border-warm-sand text-ink-primary font-semibold hover:border-primary transition-colors min-h-[56px]"
              >
                <Mic className="w-5 h-5 text-primary" />
                <span>No, say it again</span>
              </button>
              <button
                onClick={() => setPendingTranscript(null)}
                className="px-4 py-3 rounded-2xl text-ink-secondary font-semibold hover:text-ink-primary min-h-[56px]"
              >
                Type instead
              </button>
            </div>
          </div>
        )}

        {/* Input Bar with Large Mic Button */}
        <div className="mt-4 pt-3 border-t border-warm-sand flex items-center gap-3">
          {/* Microphone language */}
          <button
            onClick={toggleMicLang}
            className="h-14 px-3 rounded-2xl bg-white border-2 border-warm-sand hover:border-primary flex items-center gap-1.5 shrink-0 font-bold text-ink-primary"
            title="Change the language I listen for"
            aria-label={`Listening language: ${micLang === 'hi-IN' ? 'Hindi' : 'English'}. Tap to change.`}
          >
            <Languages className="w-5 h-5 text-primary" />
            <span>{micLang === 'hi-IN' ? 'हिंदी' : 'EN'}</span>
          </button>

          {/* Big Mic Button */}
          <button
            onClick={handleMicToggle}
            disabled={isThinking}
            className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 shadow-soft transition-all hover:scale-105 active:scale-95 ${
              isListening
                ? 'bg-red-500 text-white animate-pulse ring-4 ring-red-200'
                : 'bg-primary hover:bg-primary-hover text-white'
            }`}
            title={isListening ? "Stop listening" : "Talk with your voice"}
            aria-label={isListening ? "Stop voice listening" : "Start voice listening"}
          >
            {isListening ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
          </button>

          {/* Text input with fallback */}
          <div className="flex-1 relative flex items-center">
            <input
              type="text"
              value={inputText}
              onChange={(e) => { setInputText(e.target.value); if (pendingTranscript) setPendingTranscript(null); }}
              onKeyDown={(e) => e.key === 'Enter' && !isThinking && handleUserSubmit(inputText)}
              disabled={isThinking}
              placeholder="Kuch bhi kahiye… Type anything you like"
              className="w-full bg-white rounded-2xl py-3.5 pl-4 pr-12 text-ink-primary placeholder:text-ink-muted border-2 border-warm-sand focus:border-primary shadow-sm outline-none text-base sm:text-lg"
            />
            <button
              onClick={() => handleUserSubmit(inputText)}
              disabled={!inputText.trim() || isThinking}
              className="absolute right-2.5 p-2 rounded-xl bg-primary text-white disabled:opacity-30 disabled:pointer-events-none hover:bg-primary-hover transition-colors"
              aria-label="Send message"
            >
              <Send className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
