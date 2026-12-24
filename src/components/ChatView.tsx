import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Loader2,
  Pencil,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import type {
  ChatMessageDoc,
  ChatSessionDoc,
  DeviceCapabilities,
  HFModelSummary,
  LocalModelStatus,
  UserSettingsData,
} from '../types/tgai.ts';
import { fetchBrowserRunnableModels } from '../lib/hfCatalog.ts';
import { localRuntime, type RuntimeSnapshot } from '../lib/localRuntime.ts';
import { colabClient, type ColabState } from '../lib/colabClient.ts';
import {
  buildEffectiveSystemPrompt,
  isReasoningModelId,
  stripThinkingOutput,
  type ResponseLanguageMode,
} from '../lib/textSanitizer.ts';
import { ExecutionStatusStrip } from './ExecutionStatusStrip.tsx';
import { MarkdownRenderer } from './MarkdownRenderer.tsx';
import { ModelPreFlightModal } from './ModelPreFlightModal.tsx';

const COLAB_OPTION_PREFIX = 'colab::';
const LANG_PREF_KEY = 'tgai_chat_lang_v1';
const HIDE_THINK_KEY = 'tgai_chat_hide_think_v1';
const CHAT_PARAMS_KEY = 'tgai_chat_params_v1';

function readChatParams(): {
  temperature: number;
  topP: number;
  repetitionPenalty: number;
  maxNewTokens: number;
} {
  const defaults = { temperature: 0.7, topP: 0.9, repetitionPenalty: 1.05, maxNewTokens: 0 };
  try {
    const raw = localStorage.getItem(CHAT_PARAMS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<typeof defaults>;
    return {
      temperature: typeof p.temperature === 'number' && p.temperature >= 0 && p.temperature <= 2 ? p.temperature : defaults.temperature,
      topP: typeof p.topP === 'number' && p.topP >= 0.05 && p.topP <= 1 ? p.topP : defaults.topP,
      repetitionPenalty:
        typeof p.repetitionPenalty === 'number' && p.repetitionPenalty >= 1 && p.repetitionPenalty <= 1.5
          ? p.repetitionPenalty
          : defaults.repetitionPenalty,
      maxNewTokens: typeof p.maxNewTokens === 'number' && p.maxNewTokens >= 0 ? Math.round(p.maxNewTokens) : defaults.maxNewTokens,
    };
  } catch {
    return defaults;
  }
}

interface Props {
  isDark: boolean;
  settings: UserSettingsData;
  capabilities: DeviceCapabilities | null;
  activeChat: ChatSessionDoc | null;
  messages: ChatMessageDoc[];
  preferredModelId: string;
  onModelChange: (modelId: string) => void;
  onCreateChatIfNeeded: (firstPrompt: string, modelId: string, engineId: string, systemPrompt: string) => Promise<string>;
  onPersistMessage: (chatId: string, msg: Omit<ChatMessageDoc, 'ownerId' | 'chatId' | 'createdAt'>) => Promise<void>;
  onUpdateChatMeta: (
    chatId: string,
    patch: { title?: string; modelId?: string; engineId?: string; messageCount?: number; lastMessagePreview?: string },
  ) => Promise<void>;
  onMessagesChange: React.Dispatch<React.SetStateAction<ChatMessageDoc[]>>;
  onReplaceAllMessages?: (chatId: string, msgs: ChatMessageDoc[]) => void;
}

export function ChatView({
  isDark,
  settings,
  capabilities,
  activeChat,
  messages,
  preferredModelId,
  onModelChange,
  onCreateChatIfNeeded,
  onPersistMessage,
  onUpdateChatMeta,
  onMessagesChange,
  onReplaceAllMessages,
}: Props) {
  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());

  const [input, setInput] = useState('');
  const [systemPrompt, setSystemPrompt] = useState(activeChat?.systemPrompt || settings.defaultSystemPrompt);
  const [showParams, setShowParams] = useState(false);
  const [temperature, setTemperature] = useState(() => readChatParams().temperature);
  const [topP, setTopP] = useState(() => readChatParams().topP);
  const [repetitionPenalty, setRepetitionPenalty] = useState(() => readChatParams().repetitionPenalty);
  const [maxNewTokens, setMaxNewTokens] = useState(() => readChatParams().maxNewTokens);

  useEffect(() => {
    try {
      localStorage.setItem(
        CHAT_PARAMS_KEY,
        JSON.stringify({ temperature, topP, repetitionPenalty, maxNewTokens }),
      );
    } catch {
      // ignore storage errors
    }
  }, [temperature, topP, repetitionPenalty, maxNewTokens]);
  const [responseLanguage, setResponseLanguage] = useState<ResponseLanguageMode>(() => {
    try {
      return localStorage.getItem(LANG_PREF_KEY) === 'auto' ? 'auto' : 'tr';
    } catch {
      return 'tr';
    }
  });
  const [hideThinking, setHideThinking] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HIDE_THINK_KEY) !== 'false';
    } catch {
      return true;
    }
  });

  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());
  const [colabState, setColabState] = useState<ColabState>(colabClient.getState());
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinkingChars, setStreamingThinkingChars] = useState(0);
  const [streamingElapsedSec, setStreamingElapsedSec] = useState(0);
  const [switchingFast, setSwitchingFast] = useState(false);
  const [lastLatency, setLastLatency] = useState<number | null>(null);
  const [lastTokensPerSec, setLastTokensPerSec] = useState<number | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);

  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => localRuntime.subscribe(setSnap), []);
  useEffect(() => colabClient.subscribe(setColabState), []);

  useEffect(() => {
    setSystemPrompt(activeChat?.systemPrompt || settings.defaultSystemPrompt);
  }, [activeChat?.id, activeChat?.systemPrompt, settings.defaultSystemPrompt]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingText]);

  useEffect(() => {
    if (!streaming) {
      setStreamingElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setStreamingElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [streaming]);

  // Refresh cached list whenever runtime status transitions
  useEffect(() => {
    setCachedIds(
      new Set(
        localRuntime
          .getCachedIndex()
          .filter((m) => m.isComplete !== false)
          .map((m) => m.modelId),
      ),
    );
  }, [snap.status, snap.activeModelId, snap.downloadingModelId]);

  // Strictly load ONLY browser-runnable text-generation models (never embedding/image/audio models!)
  useEffect(() => {
    let active = true;
    setLoadingModels(true);
    fetchBrowserRunnableModels({ task: 'text-generation', limit: 30 })
      .then((list) => {
        if (!active) return;
        const textGenOnly = list.filter(
          (m) => m.compatibility.browserRunnable && m.compatibility.browserTask === 'text-generation',
        );
        setModels(textGenOnly);

        const cachedChatModels = localRuntime
          .getCachedIndex()
          .filter((m) => m.task === 'text-generation')
          .map((m) => m.modelId);

        if (!preferredModelId) {
          const defaultPick =
            (settings.defaultChatModel &&
              (textGenOnly.some((m) => m.id === settings.defaultChatModel) ||
                cachedChatModels.includes(settings.defaultChatModel))
              ? settings.defaultChatModel
              : '') ||
            cachedChatModels[0] ||
            textGenOnly[0]?.id ||
            '';
          if (defaultPick) onModelChange(defaultPick);
        }
      })
      .finally(() => {
        if (active) setLoadingModels(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Combine cached text-generation models + live catalog text-generation models
  const selectableModels = useMemo(() => {
    const map = new Map<string, { id: string; label: string; dtype: 'q4' | 'q8' | 'fp16' | 'fp32'; cached: boolean; ramGb: number | null; uncensored?: string }>();
    for (const c of localRuntime.getCachedIndex()) {
      if (c.task !== 'text-generation') continue;
      map.set(c.modelId, {
        id: c.modelId,
        label: `${c.modelId} [Önbellekte]`,
        dtype: (c.dtype === 'q8' || c.dtype === 'fp16' || c.dtype === 'fp32' ? c.dtype : 'q4'),
        cached: true,
        ramGb: null,
      });
    }
    for (const m of models) {
      if (!m.compatibility.browserRunnable || m.compatibility.browserTask !== 'text-generation') continue;
      const existing = map.get(m.id);
      const unc = m.compatibility.uncensoredAssessment?.categoryTr;
      map.set(m.id, {
        id: m.id,
        label: `${m.id}${existing?.cached ? ' [Önbellekte]' : ''}${unc ? ` · ${unc}` : ''}`,
        dtype: m.compatibility.recommendedDtype,
        cached: Boolean(existing?.cached),
        ramGb: m.compatibility.estimatedRamGb,
        uncensored: unc,
      });
    }
    if (preferredModelId && !map.has(preferredModelId)) {
      map.set(preferredModelId, {
        id: preferredModelId,
        label: `${preferredModelId} [Seçili]`,
        dtype: 'q4',
        cached: cachedIds.has(preferredModelId),
        ramGb: null,
      });
    }
    return Array.from(map.values());
  }, [models, preferredModelId, cachedIds]);

  const activeModelMeta = selectableModels.find((m) => m.id === preferredModelId) || selectableModels[0] || null;
  const activeModelId = activeModelMeta?.id || '';

  const effectiveStatus: LocalModelStatus = useMemo(() => {
    if (!activeModelId) return 'not_downloaded';
    if (snap.downloadingModelId === activeModelId && snap.status === 'downloading') return 'downloading';
    if (snap.activeModelId === activeModelId) return snap.status;
    const rec = localRuntime.getCachedIndex().find((m) => m.modelId === activeModelId);
    if (rec) return rec.isComplete === false ? 'paused' : 'downloaded';
    return 'not_downloaded';
  }, [activeModelId, snap.activeModelId, snap.downloadingModelId, snap.status, cachedIds]);

  const handlePreload = () => {
    if (!activeModelId || streaming) return;
    setPreflightOpen(true);
  };

  const colabActiveModel = colabState.connected ? colabState.lastStatus?.active_model || '' : '';
  const colabGpuName =
    colabState.lastStatus?.hardware?.gpu_name || colabState.lastStatus?.device || 'GPU';
  const useColab = Boolean(colabActiveModel && colabState.preferForChat);
  const colabOptionValue = colabActiveModel ? `${COLAB_OPTION_PREFIX}${colabActiveModel}` : '';
  const dropdownValue = useColab ? colabOptionValue : activeModelId;
  const effectiveCanSend = Boolean(useColab ? colabActiveModel : activeModelId);
  const activeIsReasoning = useColab
    ? isReasoningModelId(colabActiveModel)
    : isReasoningModelId(activeModelId);

  const handleLoadColabModel = async (modelId: string, quantization: '4bit' | 'fp16') => {
    if (!colabState.connected || switchingFast) return;
    if (streaming) colabClient.stopGeneration();
    setSwitchingFast(true);
    try {
      await colabClient.loadModel({ modelId, quantization });
      setLastResult(`${modelId} (${quantization.toUpperCase()}) Colab GPU üzerine yükleniyor...`);
    } catch (err) {
      setLastResult(err instanceof Error ? err.message : 'Model başlatılamadı.');
    } finally {
      setSwitchingFast(false);
    }
  };

  const runSend = async (promptText: string, baseMessages: ChatMessageDoc[], replaceExisting = false) => {
    if (!promptText.trim() || streaming) return;
    const effectiveModelId = useColab ? colabActiveModel : activeModelId;
    if (!effectiveModelId) {
      setLastResult('Lütfen listeden tarayıcıda çalışabilen bir sohbet modeli seçin veya Colab GPU bağlayın.');
      return;
    }

    setStreaming(true);
    setStreamingText('');
    setStreamingThinkingChars(0);
    setLastResult(null);
    setLastTokensPerSec(null);

    const effectiveSystemPrompt = buildEffectiveSystemPrompt(systemPrompt, responseLanguage);

    const chatId = await onCreateChatIfNeeded(
      promptText,
      effectiveModelId,
      useColab ? 'colab-gpu' : 'transformers-js',
      effectiveSystemPrompt,
    );

    const userMsgId = `u_${Date.now()}`;
    const userMsg: ChatMessageDoc = {
      id: userMsgId,
      ownerId: settings.ownerId || 'local',
      chatId,
      role: 'user',
      content: promptText,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...baseMessages, userMsg];
    onMessagesChange(nextHistory);
    if (replaceExisting && onReplaceAllMessages) {
      onReplaceAllMessages(chatId, nextHistory);
    } else {
      await onPersistMessage(chatId, { id: userMsgId, role: 'user', content: promptText });
    }

    let rawAccumulated = '';
    let accumulated = '';
    let suppressedAnyThinking = false;
    let resolvedEngine = useColab ? 'colab-gpu' : 'wasm';
    let resolvedHardware = useColab ? `Colab GPU (${colabGpuName})` : 'WASM';
    let resolvedLatency = 0;
    let resolvedTps: number | undefined;
    let errorMsg = '';

    try {
      const conversationPayload: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
      if (effectiveSystemPrompt) {
        conversationPayload.push({ role: 'system', content: effectiveSystemPrompt });
      }
      for (const m of nextHistory.slice(-12)) {
        conversationPayload.push({ role: m.role, content: m.content });
      }

      if (useColab) {
        const res = await colabClient.streamChat({
          messages: conversationPayload,
          systemPrompt: effectiveSystemPrompt,
          temperature,
          topP,
          maxTokens: maxNewTokens > 0 ? maxNewTokens : null,
          repetitionPenalty,
          enableThinking: !hideThinking,
          responseLanguage,
          onDelta: (delta) => {
            rawAccumulated += delta;
            const cleaned = stripThinkingOutput(rawAccumulated, hideThinking);
            if (cleaned.suppressedThinking) {
              suppressedAnyThinking = true;
              setStreamingThinkingChars(rawAccumulated.length);
            }
            accumulated = cleaned.text;
            setStreamingText(cleaned.text);
          },
        });
        rawAccumulated = res.finalText || rawAccumulated;
        const cleanedFinal = stripThinkingOutput(rawAccumulated, hideThinking);
        if (cleanedFinal.suppressedThinking) suppressedAnyThinking = true;
        accumulated = cleanedFinal.text;
        resolvedEngine = 'colab-gpu';
        resolvedHardware = `Colab GPU (${colabState.lastStatus?.hardware?.gpu_name || res.device})`;
        resolvedLatency = res.latencyMs;
        setLastLatency(resolvedLatency);
        setLastResult(accumulated ? 'Tamamlandı (Colab GPU)' : suppressedAnyThinking ? 'Token sınırı aşıldı' : 'Durduruldu');
      } else {
        // Auto-download & load into browser cache if not yet loaded
        let resolvedDevice: 'webgpu' | 'wasm' = 'wasm';
        if (!(snap.activeModelId === activeModelId && snap.status === 'ready')) {
          const loadRes = await localRuntime.loadModel({
            modelId: activeModelId,
            task: 'text-generation',
            dtype: activeModelMeta?.dtype || 'q4',
            devicePreference: settings.computePreference || 'auto',
          });
          resolvedDevice = loadRes.device;
          setCachedIds((prev) => new Set([...prev, activeModelId]));
        } else {
          resolvedDevice = snap.device || 'wasm';
        }

        const genRes = await localRuntime.generate({
          modelId: activeModelId,
          messages: conversationPayload,
          maxNewTokens: maxNewTokens > 0 ? maxNewTokens : null,
          temperature,
          topP,
          onDelta: (delta) => {
            rawAccumulated += delta;
            const cleaned = stripThinkingOutput(rawAccumulated, hideThinking);
            if (cleaned.suppressedThinking) {
              suppressedAnyThinking = true;
              setStreamingThinkingChars(rawAccumulated.length);
            }
            accumulated = cleaned.text;
            setStreamingText(cleaned.text);
          },
        });

        rawAccumulated = genRes.finalText || rawAccumulated;
        const cleanedLocal = stripThinkingOutput(rawAccumulated, hideThinking);
        if (cleanedLocal.suppressedThinking) suppressedAnyThinking = true;
        accumulated = cleanedLocal.text;
        resolvedDevice = genRes.device;
        resolvedEngine = resolvedDevice;
        resolvedHardware = resolvedDevice === 'webgpu' ? 'WebGPU' : 'WASM';
        resolvedLatency = genRes.latencyMs;
        resolvedTps = genRes.tokensPerSec;
        setLastLatency(resolvedLatency);
        setLastTokensPerSec(resolvedTps ?? null);
        setLastResult(accumulated ? 'Tamamlandı (Yerel)' : suppressedAnyThinking ? 'Token sınırı aşıldı' : 'Durduruldu');
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Model çalıştırılırken hata oluştu.';
      setLastResult('Hata');
    } finally {
      setStreaming(false);
      setStreamingText('');
      setStreamingThinkingChars(0);
    }

    const assistantContent =
      accumulated ||
      (errorMsg
        ? `**İşlem tamamlanamadı:** ${errorMsg}`
        : suppressedAnyThinking
          ? 'Model yalnızca gizli düşünme adımı üretti ve gerçek yanıt vermeden durdu. Doğrudan Türkçe ve hızlı kod/yanıt üreten bir model (ör. Qwen2.5-Coder-7B-Instruct / Qwen2.5-Coder-3B-Instruct) seçin.'
          : 'Yanıt durduruldu.');
    const asstId = `a_${Date.now()}`;
    const asstMsg: ChatMessageDoc = {
      id: asstId,
      ownerId: settings.ownerId || 'local',
      chatId,
      role: 'assistant',
      content: assistantContent,
      modelId: effectiveModelId,
      engineId: resolvedEngine,
      hardware: resolvedHardware,
      latencyMs: resolvedLatency || undefined,
      tokensPerSec: resolvedTps,
      errorMessage: errorMsg || undefined,
      createdAt: new Date().toISOString(),
    };
    const finalList = [...nextHistory, asstMsg];
    onMessagesChange(finalList);
    if (replaceExisting && onReplaceAllMessages) {
      onReplaceAllMessages(chatId, finalList);
    } else {
      await onPersistMessage(chatId, {
        id: asstId,
        role: 'assistant',
        content: assistantContent,
        modelId: asstMsg.modelId,
        engineId: asstMsg.engineId,
        hardware: asstMsg.hardware,
        latencyMs: asstMsg.latencyMs,
        tokensPerSec: asstMsg.tokensPerSec,
        errorMessage: asstMsg.errorMessage,
      });
    }
    await onUpdateChatMeta(chatId, {
      modelId: effectiveModelId,
      engineId: resolvedEngine,
      messageCount: finalList.length,
      lastMessagePreview: assistantContent.replace(/\s+/g, ' ').slice(0, 140),
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const txt = input.trim();
    if (!txt || streaming) return;
    setInput('');
    void runSend(txt, messages);
  };

  const handleRegenerate = () => {
    if (streaming || messages.length === 0) return;
    const lastUserIdx = [...messages].map((m) => m.role).lastIndexOf('user');
    if (lastUserIdx === -1) return;
    const promptText = messages[lastUserIdx].content;
    const trimmed = messages.slice(0, lastUserIdx);
    void runSend(promptText, trimmed, true);
  };

  const handleEditSave = (msgId: string) => {
    const txt = editingText.trim();
    if (!txt || streaming) return;
    const idx = messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;
    setEditingMsgId(null);
    setEditingText('');
    const trimmed = messages.slice(0, idx);
    void runSend(txt, trimmed, true);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex flex-col h-full min-h-[calc(100vh-56px)]">
      <ExecutionStatusStrip
        activeModelId={useColab ? colabActiveModel : activeModelId || null}
        supportedTask="text-generation"
        status={useColab ? (streaming ? 'running' : 'ready') : effectiveStatus}
        device={useColab ? null : snap.activeModelId === activeModelId ? snap.device : null}
        runtimeLabelOverride={useColab ? `Colab GPU (${colabGpuName})` : null}
        capabilities={capabilities}
        progress={
          useColab
            ? null
            : snap.activeModelId === activeModelId || snap.downloadingModelId === activeModelId
              ? snap.progress
              : null
        }
        lastResult={
          useColab
            ? lastResult || `Colab GPU hazır (${colabState.lastStatus?.quantization?.toUpperCase() || 'GPU'})`
            : lastResult
        }
        latencyMs={lastLatency}
        tokensPerSec={lastTokensPerSec}
        onPauseDownload={
          !useColab && snap.downloadingModelId === activeModelId
            ? () => localRuntime.pauseDownload(activeModelId)
            : undefined
        }
      />

      {/* Toolbar: Colab GPU model (if loaded) + browser-runnable ONNX text-generation models */}
      <div className="border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0B1120]">
        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
          <select
            value={dropdownValue}
            onChange={(e) => {
              const val = e.target.value;
              if (val.startsWith(COLAB_OPTION_PREFIX)) {
                colabClient.setPreferForChat(true);
              } else {
                colabClient.setPreferForChat(false);
                onModelChange(val);
              }
            }}
            disabled={streaming}
            className="flex-1 min-w-[220px] max-w-xl px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[36px]"
          >
            {colabActiveModel && (
              <optgroup label="Google Colab GPU (Bağlı &amp; Yüklü)">
                <option value={colabOptionValue}>
                  {colabActiveModel} [Colab GPU · {colabGpuName} · {(colabState.lastStatus?.quantization || 'GPU').toUpperCase()}]
                </option>
              </optgroup>
            )}
            <optgroup label="Yerel Tarayıcı Modelleri (WebGPU / WASM)">
              {loadingModels && selectableModels.length === 0 && (
                <option value="">Tarayıcıda çalışabilen sohbet modelleri aranıyor...</option>
              )}
              {!loadingModels && selectableModels.length === 0 && (
                <option value="">Uygun sohbet modeli bulunamadı</option>
              )}
              {selectableModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </optgroup>
          </select>

          {!useColab && activeModelId && !cachedIds.has(activeModelId) && effectiveStatus !== 'downloading' && (
            <button
              type="button"
              disabled={streaming}
              onClick={handlePreload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-blue-500/40 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 whitespace-nowrap min-h-[36px]"
            >
              <Download className="w-3.5 h-3.5" />
              Ön Kontrol &amp; İndir
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowParams((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap min-h-[36px]"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Parametreler
        </button>
      </div>

      {/* Collapsible Parameters */}
      {showParams && (
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-4 sm:px-6 py-4 space-y-3 text-xs">
          <div>
            <label className="block text-slate-500 mb-1">Sistem Talimatı</label>
            <textarea
              rows={2}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <label className="space-y-1">
              <span className="text-slate-500 block">Yanıt Dili</span>
              <select
                value={responseLanguage}
                onChange={(e) => {
                  const val: ResponseLanguageMode = e.target.value === 'auto' ? 'auto' : 'tr';
                  setResponseLanguage(val);
                  try {
                    localStorage.setItem(LANG_PREF_KEY, val);
                  } catch {
                    // ignore
                  }
                }}
                className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-xs"
              >
                <option value="tr">Türkçe (Zorunlu)</option>
                <option value="auto">Otomatik (Serbest)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 block">Temperature ({temperature})</span>
              <input type="range" min="0" max="1.5" step="0.05" value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} className="w-full" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 block">Top-p ({topP})</span>
              <input type="range" min="0.1" max="1" step="0.05" value={topP} onChange={(e) => setTopP(Number(e.target.value))} className="w-full" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 block">Tekrar Cezası ({repetitionPenalty})</span>
              <input type="range" min="1" max="1.35" step="0.01" value={repetitionPenalty} onChange={(e) => setRepetitionPenalty(Number(e.target.value))} className="w-full" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500 flex items-center justify-between gap-2">
                <span>Maks. yeni token</span>
                <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                  {maxNewTokens <= 0 ? 'Sınırsız' : `${maxNewTokens}`}
                </span>
              </span>
              <input
                type="number"
                min={0}
                step={256}
                value={maxNewTokens}
                onChange={(e) => setMaxNewTokens(Math.max(0, Number(e.target.value) || 0))}
                placeholder="0 = Sınırsız"
                className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-transparent font-mono tabular-nums"
              />
              <div className="flex flex-wrap gap-1 pt-0.5">
                {[
                  { label: 'Sınırsız', val: 0 },
                  { label: '2048', val: 2048 },
                  { label: '4096', val: 4096 },
                  { label: '8192', val: 8192 },
                  { label: '16384', val: 16384 },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    onClick={() => setMaxNewTokens(preset.val)}
                    className={`px-1.5 py-0.5 text-[10px] rounded border ${
                      maxNewTokens === preset.val
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'border-slate-300 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <span className="text-[10px] text-slate-400 block">
                0 = Sınırsız (model bitirince otomatik durur)
              </span>
            </label>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideThinking}
              onChange={(e) => {
                const next = e.target.checked;
                setHideThinking(next);
                try {
                  localStorage.setItem(HIDE_THINK_KEY, String(next));
                } catch {
                  // ignore
                }
              }}
              className="rounded border-slate-400"
            />
            <span>İngilizce düşünme adımlarını (&lt;think&gt; / &quot;Here&apos;s a thinking process&quot;) gizle</span>
          </label>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
        {messages.length === 0 && !streaming && (
          <div className="max-w-2xl mx-auto py-12 text-center space-y-3">
            <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              {useColab ? 'TG AI · Google Colab GPU Sohbet' : 'TG AI Yerel Sohbet'}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {useColab
                ? `Mesajlarınız doğrudan bağlı Google Colab ${colabGpuName} sunucusunda çalışan modele iletilir ve yanıtlar Türkçe olarak akışlı döndürülür.`
                : 'Seçtiğiniz açık kaynak Hugging Face ONNX modeli hiçbir API anahtarı veya ücret gerektirmeden doğrudan tarayıcınızda çalışır. İlk kullanımda model ağırlıkları tarayıcı önbelleğine indirilir ve sonraki açılışlarda çevrimdışı olarak tekrar indirilmeden kullanılır.'}
            </p>
            {useColab ? (
              <div className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                Aktif Colab Modeli: {colabActiveModel} · Donanım: {colabGpuName} · Mod: {(colabState.lastStatus?.quantization || 'GPU').toUpperCase()}
              </div>
            ) : activeModelMeta ? (
              <div className="text-xs font-mono text-slate-500">
                Seçili: {activeModelMeta.id} · Biçim: ONNX ({activeModelMeta.dtype.toUpperCase()})
                {activeModelMeta.ramGb ? ` · ~${activeModelMeta.ramGb} GB RAM` : ''}
              </div>
            ) : null}
          </div>
        )}

        <div className="max-w-3xl mx-auto space-y-6">
          {messages.map((msg) => {
            const isEditing = editingMsgId === msg.id;
            return (
              <div key={msg.id} className="border-b border-slate-200/70 dark:border-slate-800/70 pb-5">
                <div className="flex items-center justify-between gap-2 mb-2 text-xs text-slate-500">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {msg.role === 'user' ? 'Siz' : 'TG AI'}
                    </span>
                    {msg.modelId && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{msg.modelId}</span>
                      </>
                    )}
                    {msg.hardware && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{msg.hardware}</span>
                      </>
                    )}
                    {typeof msg.latencyMs === 'number' && msg.latencyMs > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {(msg.latencyMs / 1000).toFixed(1)} sn
                          {msg.tokensPerSec ? `, ${msg.tokensPerSec} tok/sn` : ''}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="inline-flex items-center gap-2">
                    {msg.role === 'user' && !streaming && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMsgId(msg.id);
                          setEditingText(msg.content);
                        }}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white transition-colors"
                        title="Mesajı düzenle ve yeniden çalıştır"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Düzenle</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(msg.id, msg.content)}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white transition-colors"
                    >
                      {copiedId === msg.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedId === msg.id ? 'Kopyalandı' : 'Kopyala'}</span>
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-2">
                    <textarea
                      rows={3}
                      value={editingText}
                      onChange={(e) => setEditingText(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-md border border-blue-500 bg-transparent focus:outline-none"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleEditSave(msg.id)}
                        className="px-3 py-1.5 text-xs font-medium rounded bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        Kaydet ve Yeniden Çalıştır
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMsgId(null);
                          setEditingText('');
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700"
                      >
                        <X className="w-3.5 h-3.5" />
                        İptal
                      </button>
                    </div>
                  </div>
                ) : (
                  <MarkdownRenderer content={msg.content} isDark={isDark} />
                )}
              </div>
            );
          })}

          {streaming && (
            <div className="pb-5 space-y-2">
              <div className="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>
                    {useColab
                      ? streamingThinkingChars > 0 && !streamingText
                        ? `Model düşünme metni üretiyor (${streamingThinkingChars} krk · ${streamingElapsedSec} sn)...`
                        : `TG AI · Colab GPU yanıt üretiliyor... (${streamingElapsedSec} sn)`
                      : effectiveStatus === 'downloading'
                        ? 'Model tarayıcı önbelleğine indiriliyor...'
                        : `TG AI · Yerel yanıt üretiliyor... (${streamingElapsedSec} sn)`}
                  </span>
                </span>
                {useColab && streamingThinkingChars > 120 && !streamingText && (
                  <div className="inline-flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleLoadColabModel('Qwen/Qwen2.5-Coder-7B-Instruct', '4bit')}
                      disabled={switchingFast}
                      className="px-2 py-0.5 text-[11px] font-medium rounded bg-blue-600 hover:bg-blue-700 text-white"
                    >
                      Durdur &amp; Coder-7B Yükle
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLoadColabModel('Qwen/Qwen2.5-Coder-3B-Instruct', 'fp16')}
                      disabled={switchingFast}
                      className="px-2 py-0.5 text-[11px] font-medium rounded bg-amber-600 hover:bg-amber-700 text-white"
                    >
                      Hızlı Coder-3B (FP16)
                    </button>
                  </div>
                )}
              </div>
              <MarkdownRenderer
                content={
                  streamingText ||
                  (effectiveStatus === 'downloading'
                    ? 'Model ağırlıkları ilk kullanım için indiriliyor. Üst çubuktan ilerlemeyi izleyebilirsiniz.'
                    : streamingThinkingChars > 0
                      ? 'Düşünme adımları gizleniyor; asıl Türkçe yanıt bekleniyor...'
                      : 'Yanıt hazırlanıyor...')
                }
                isDark={isDark}
              />
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      {/* Warning banner if active model is a slow reasoning model */}
      {useColab && activeIsReasoning && (
        <div className="border-t border-amber-500/30 bg-amber-500/10 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-amber-800 dark:text-amber-200">
            <strong>{colabActiveModel}</strong> düşünme (reasoning) modeli olduğu için yavaş çalışır. Ücretsiz kodlama için düşünme yapmayan <strong>Qwen2.5-Coder</strong> serisine geçin:
          </span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={switchingFast || Boolean(colabState.lastStatus?.is_loading)}
              onClick={() => void handleLoadColabModel('Qwen/Qwen2.5-Coder-7B-Instruct', '4bit')}
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-medium whitespace-nowrap"
            >
              Coder-7B (4-bit · En İyi Kod)
            </button>
            <button
              type="button"
              disabled={switchingFast || Boolean(colabState.lastStatus?.is_loading)}
              onClick={() => void handleLoadColabModel('Qwen/Qwen2.5-Coder-3B-Instruct', 'fp16')}
              className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white font-medium whitespace-nowrap"
            >
              Coder-3B (FP16 · Hızlı)
            </button>
          </div>
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-4 sm:px-6 py-3"
      >
        <div className="max-w-3xl mx-auto flex items-end gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder="Mesajınızı yazın... (Enter gönderir, Shift+Enter yeni satır)"
            className="flex-1 px-3.5 py-2.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-transparent resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
          />

          {messages.length > 0 && !streaming && (
            <button
              type="button"
              onClick={handleRegenerate}
              title="Son yanıtı yeniden oluştur"
              className="p-2.5 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}

          {streaming ? (
            <button
              type="button"
              onClick={() => (useColab ? colabClient.stopGeneration() : localRuntime.stop())}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium rounded-md bg-rose-600 hover:bg-rose-700 text-white shrink-0 min-h-[44px]"
            >
              <Square className="w-4 h-4" />
              Durdur
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() || !effectiveCanSend}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white shrink-0 min-h-[44px]"
            >
              <Send className="w-4 h-4" />
              Gönder
            </button>
          )}
        </div>
      </form>

      {preflightOpen && activeModelId && (
        <ModelPreFlightModal
          modelId={activeModelId}
          capabilities={capabilities}
          computePreference={settings.computePreference || 'auto'}
          onClose={() => setPreflightOpen(false)}
          onChanged={() => {
            setCachedIds(
              new Set(
                localRuntime
                  .getCachedIndex()
                  .filter((m) => m.isComplete !== false)
                  .map((m) => m.modelId),
              ),
            );
          }}
          onLoadReady={() => setPreflightOpen(false)}
        />
      )}
    </div>
  );
}
