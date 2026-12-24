import {
  env,
  InterruptableStoppingCriteria,
  pipeline,
  TextStreamer,
} from '@huggingface/transformers';
import type { BrowserTask } from '../types/tgai.ts';
import { createIdbTransformersCache } from '../lib/idbModelStore.ts';

// Strictly browser-local chunked IndexedDB cache (zero tokens, zero server APIs, zero single-blob Cache duplication!)
env.allowLocalModels = false;
env.useCustomCache = true;
env.customCache = createIdbTransformersCache();
env.useBrowserCache = false;

// Prevent pthread/SharedArrayBuffer crashes inside sandboxed iframes without COOP/COEP
try {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const onnxWasm = (env as any)?.backends?.onnx?.wasm;
  if (onnxWasm && !self.crossOriginIsolated) {
    onnxWasm.numThreads = 1;
    onnxWasm.proxy = false;
  }
} catch {
  // ignore
}

type WorkerMsg =
  | { type: 'check-device' }
  | {
      type: 'load';
      requestId: string;
      modelId: string;
      task: BrowserTask;
      dtype?: string;
      devicePreference?: 'auto' | 'webgpu' | 'wasm';
      estimatedPeakRamMb?: number;
      largestFileBytes?: number;
    }
  | {
      type: 'generate';
      requestId: string;
      modelId: string;
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      maxNewTokens?: number | null;
      temperature?: number;
      topP?: number;
    }
  | {
      type: 'run-task';
      requestId: string;
      modelId: string;
      task: BrowserTask;
      payload: unknown;
      dtype?: string;
      devicePreference?: 'auto' | 'webgpu' | 'wasm';
    }
  | { type: 'stop' }
  | { type: 'unload'; modelId?: string };

// Strictly keep AT MOST 1 active model pipeline in RAM to prevent browser tab OOM crashes!
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let activeEntry: { modelId: string; task: BrowserTask; pipe: any; device: 'webgpu' | 'wasm'; dtype: string } | null = null;
let stoppingCriteria = new InterruptableStoppingCriteria();

async function detectWebGPU(): Promise<{
  available: boolean;
  gpuName: string | null;
  maxBufferSizeBytes: number | null;
  maxStorageBufferBindingSizeBytes: number | null;
}> {
  try {
    const nav = self.navigator as Navigator & {
      gpu?: {
        requestAdapter: () => Promise<{
          info?: { device?: string; vendor?: string; description?: string };
          limits?: { maxBufferSize?: number; maxStorageBufferBindingSize?: number };
        } | null>;
      };
    };
    if (!nav.gpu) {
      return { available: false, gpuName: null, maxBufferSizeBytes: null, maxStorageBufferBindingSizeBytes: null };
    }
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return { available: false, gpuName: null, maxBufferSizeBytes: null, maxStorageBufferBindingSizeBytes: null };
    }
    const info = adapter.info;
    const gpuName = info?.description || info?.device || info?.vendor || 'WebGPU GPU';
    return {
      available: true,
      gpuName,
      maxBufferSizeBytes: typeof adapter.limits?.maxBufferSize === 'number' ? adapter.limits.maxBufferSize : null,
      maxStorageBufferBindingSizeBytes:
        typeof adapter.limits?.maxStorageBufferBindingSize === 'number'
          ? adapter.limits.maxStorageBufferBindingSize
          : null,
    };
  } catch {
    return { available: false, gpuName: null, maxBufferSizeBytes: null, maxStorageBufferBindingSizeBytes: null };
  }
}

function mapPlanDtypeToTransformers(dtype?: string): string {
  switch (dtype) {
    case 'q4f16':
      return 'q4f16';
    case 'q4':
      return 'q4';
    case 'int8':
    case 'uint8':
    case 'q8':
      return 'q8';
    case 'bnb4':
      return 'bnb4';
    case 'fp16':
      return 'fp16';
    case 'fp32':
      return 'fp32';
    default:
      return 'q4';
  }
}

function classifyError(err: unknown): { code: 'oom' | 'unsupported' | 'network' | 'error'; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (
    lower.includes('out of memory') ||
    lower.includes('oom') ||
    lower.includes('cannot allocate') ||
    lower.includes('aborted(oom)') ||
    lower.includes('allocation failed') ||
    lower.includes('rangeerror') ||
    lower.includes('std::bad_alloc') ||
    lower.includes('memory access out of bounds')
  ) {
    return {
      code: 'oom',
      message:
        'Tarayıcı veya WebGPU belleği bu model için yetersiz kaldı. Daha küçük bir kuantize ONNX modeli (ör. SmolLM2-135M, yolos-tiny, all-MiniLM-L6-v2) deneyin.',
    };
  }
  if (lower.includes('quota')) {
    return {
      code: 'oom',
      message: 'Tarayıcı depolama kotası doldu. Model Yönetimi bölümünden eski modelleri silin.',
    };
  }
  if (
    lower.includes('unsupported') ||
    lower.includes('could not locate file') ||
    lower.includes('404') ||
    lower.includes('model_type') ||
    lower.includes('protobuf') ||
    lower.includes('onnxruntime')
  ) {
    return {
      code: 'unsupported',
      message: `Bu model tarayıcıdaki Transformers.js / ONNX Runtime sürümüyle çalıştırılamadı (${raw.slice(0, 160)}).`,
    };
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network')) {
    return {
      code: 'network',
      message: 'Model dosyalarına erişilemedi. Önce "İndir" aşamasıyla modeli yerel depolamaya alın.',
    };
  }
  return { code: 'error', message: raw.slice(0, 260) };
}

async function disposeActivePipeline() {
  if (!activeEntry) return;
  const old = activeEntry;
  activeEntry = null;
  try {
    await old.pipe?.dispose?.();
  } catch {
    // ignore
  }
}

function formatFallbackPrompt(messages: Array<{ role: string; content: string }>): string {
  return (
    messages
      .map((m) => {
        if (m.role === 'system') return `Sistem: ${m.content}\n`;
        if (m.role === 'user') return `Kullanıcı: ${m.content}\n`;
        return `Asistan: ${m.content}\n`;
      })
      .join('') + 'Asistan: '
  );
}

async function loadPipelineSafely(params: {
  requestId: string;
  modelId: string;
  task: BrowserTask;
  dtype?: string;
  devicePreference?: 'auto' | 'webgpu' | 'wasm';
  estimatedPeakRamMb?: number;
  largestFileBytes?: number;
}) {
  if (activeEntry && activeEntry.modelId === params.modelId && activeEntry.task === params.task) {
    return activeEntry;
  }

  // Free previous model RAM BEFORE allocating anything for the new model!
  await disposeActivePipeline();

  const gpu = await detectWebGPU();
  const deviceCandidates: Array<'webgpu' | 'wasm'> =
    params.devicePreference === 'wasm'
      ? ['wasm']
      : gpu.available
        ? ['webgpu', 'wasm']
        : ['wasm'];

  // Skip WebGPU up front if the single weight file exceeds hardware maxBufferSize!
  if (
    deviceCandidates[0] === 'webgpu' &&
    gpu.maxBufferSizeBytes !== null &&
    params.largestFileBytes &&
    params.largestFileBytes > gpu.maxBufferSizeBytes
  ) {
    deviceCandidates.shift();
  }

  if (deviceCandidates.length === 0) {
    deviceCandidates.push('wasm');
  }

  // Strictly use ONLY the verified downloaded dtype — NEVER silently fall back to giant fp32 (2.9 GB)!
  const resolvedDtype = mapPlanDtypeToTransformers(params.dtype);

  // Throttle progress messages from Transformers.js (max ~1 message per 150ms)
  let lastProgressTs = 0;
  const emitProgress = (info: Record<string, unknown>) => {
    const now = performance.now();
    const status = String(info.status || '');
    if (status === 'progress' && now - lastProgressTs < 150 && Number(info.progress || 0) < 99.5) {
      return;
    }
    lastProgressTs = now;
    self.postMessage({
      type: 'progress',
      requestId: params.requestId,
      modelId: params.modelId,
      info,
    });
  };

  let lastErr: unknown = null;
  for (const device of deviceCandidates) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pipe = await (pipeline as any)(params.task, params.modelId, {
        device,
        dtype: resolvedDtype,
        progress_callback: emitProgress,
      });
      activeEntry = {
        modelId: params.modelId,
        task: params.task,
        pipe,
        device,
        dtype: resolvedDtype,
      };
      return activeEntry;
    } catch (err) {
      lastErr = err;
      const raw = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      // If missing file / 404 / unsupported model, don't retry same missing file on wasm
      if (raw.includes('404') || raw.includes('could not locate') || raw.includes('unauthorized')) {
        break;
      }
      // If OOM on WebGPU, only fall back to WASM if estimated RAM is reasonable (< 900 MB)
      if (
        (raw.includes('out of memory') || raw.includes('oom') || raw.includes('allocation')) &&
        (params.estimatedPeakRamMb ?? 0) > 900
      ) {
        break;
      }
    }
  }

  throw lastErr || new Error('Model belleğe yüklenemedi.');
}

self.addEventListener('message', async (event: MessageEvent<WorkerMsg>) => {
  const msg = event.data;

  if (msg.type === 'check-device') {
    const gpu = await detectWebGPU();
    self.postMessage({
      type: 'device-info',
      hasWebGPU: gpu.available,
      gpuName: gpu.gpuName,
      maxBufferSizeBytes: gpu.maxBufferSizeBytes,
      maxStorageBufferBindingSizeBytes: gpu.maxStorageBufferBindingSizeBytes,
    });
    return;
  }

  if (msg.type === 'stop') {
    stoppingCriteria.interrupt();
    return;
  }

  if (msg.type === 'unload') {
    if (!msg.modelId || activeEntry?.modelId === msg.modelId) {
      await disposeActivePipeline();
    }
    self.postMessage({ type: 'unloaded', modelId: msg.modelId || null });
    return;
  }

  if (msg.type === 'load') {
    try {
      const entry = await loadPipelineSafely(msg);
      self.postMessage({
        type: 'loaded',
        requestId: msg.requestId,
        modelId: msg.modelId,
        task: entry.task,
        device: entry.device,
        dtype: entry.dtype,
      });
    } catch (err) {
      const classified = classifyError(err);
      self.postMessage({
        type: 'error',
        requestId: msg.requestId,
        modelId: msg.modelId,
        code: classified.code,
        message: classified.message,
      });
    }
    return;
  }

  if (msg.type === 'generate') {
    if (!activeEntry || activeEntry.modelId !== msg.modelId) {
      self.postMessage({
        type: 'error',
        requestId: msg.requestId,
        modelId: msg.modelId,
        code: 'error',
        message: 'Model henüz belleğe yüklenmemiş. Önce modeli indirip yükleyin.',
      });
      return;
    }
    if (activeEntry.task !== 'text-generation') {
      self.postMessage({
        type: 'error',
        requestId: msg.requestId,
        modelId: msg.modelId,
        code: 'unsupported',
        message: `Seçili model "${activeEntry.task}" görevine aittir; sohbet modeli olarak çalıştırılamaz.`,
      });
      return;
    }

    stoppingCriteria = new InterruptableStoppingCriteria();
    const startMs = performance.now();
    let tokenCount = 0;

    try {
      const pipe = activeEntry.pipe;
      const streamer = new TextStreamer(pipe.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (text: string) => {
          if (text) {
            self.postMessage({
              type: 'delta',
              requestId: msg.requestId,
              modelId: msg.modelId,
              text,
            });
          }
        },
        token_callback_function: () => {
          tokenCount++;
        },
      });

      let promptInput: unknown = msg.messages;
      try {
        if (typeof pipe.tokenizer?.apply_chat_template === 'function') {
          try {
            promptInput = pipe.tokenizer.apply_chat_template(msg.messages, {
              tokenize: false,
              add_generation_prompt: true,
              enable_thinking: false,
            });
          } catch {
            promptInput = pipe.tokenizer.apply_chat_template(msg.messages, {
              tokenize: false,
              add_generation_prompt: true,
            });
          }
        } else {
          promptInput = formatFallbackPrompt(msg.messages);
        }
      } catch {
        promptInput = formatFallbackPrompt(msg.messages);
      }

      const modelMaxPos = Number(
        (pipe as { model?: { config?: { max_position_embeddings?: number } } })?.model?.config
          ?.max_position_embeddings ?? 0,
      );
      const unlimitedMax =
        Number.isFinite(modelMaxPos) && modelMaxPos >= 512
          ? Math.min(modelMaxPos, 32768)
          : 16384;
      const resolvedMaxNewTokens =
        msg.maxNewTokens && msg.maxNewTokens > 0 ? Math.round(msg.maxNewTokens) : unlimitedMax;

      const output = await pipe(promptInput, {
        max_new_tokens: resolvedMaxNewTokens,
        temperature: msg.temperature ?? 0.7,
        top_p: msg.topP ?? 0.9,
        repetition_penalty: 1.05,
        do_sample: (msg.temperature ?? 0.7) > 0,
        streamer,
        stopping_criteria: stoppingCriteria,
      });

      let finalText = '';
      try {
        const gen = Array.isArray(output) ? output[0]?.generated_text : output?.generated_text;
        if (Array.isArray(gen)) {
          const last = gen[gen.length - 1];
          finalText = typeof last?.content === 'string' ? last.content : '';
        } else if (typeof gen === 'string') {
          finalText = gen;
        }
      } catch {
        finalText = '';
      }

      const elapsedMs = Math.max(1, Math.round(performance.now() - startMs));
      const tokensPerSec = tokenCount > 0 ? Number((tokenCount / (elapsedMs / 1000)).toFixed(1)) : undefined;

      self.postMessage({
        type: 'done',
        requestId: msg.requestId,
        modelId: msg.modelId,
        finalText,
        device: activeEntry.device,
        latencyMs: elapsedMs,
        tokensPerSec,
      });
    } catch (err) {
      const classified = classifyError(err);
      self.postMessage({
        type: 'error',
        requestId: msg.requestId,
        modelId: msg.modelId,
        code: classified.code,
        message: classified.message,
      });
    }
    return;
  }

  if (msg.type === 'run-task') {
    const startMs = performance.now();
    try {
      const entry = await loadPipelineSafely({
        requestId: msg.requestId,
        modelId: msg.modelId,
        task: msg.task,
        dtype: msg.dtype,
        devicePreference: msg.devicePreference,
      });

      let result: unknown;
      if (msg.task === 'feature-extraction') {
        const p = msg.payload as { texts: string[] };
        const out = await entry.pipe(p.texts, { pooling: 'mean', normalize: true });
        result = typeof out?.tolist === 'function' ? out.tolist() : out;
      } else if (msg.task === 'summarization') {
        const p = msg.payload as { text: string; maxLength?: number };
        result = await entry.pipe(p.text, { max_new_tokens: p.maxLength || 160 });
      } else if (msg.task === 'translation') {
        const p = msg.payload as { text: string; srcLang?: string; tgtLang?: string };
        result = await entry.pipe(p.text, {
          ...(p.srcLang ? { src_lang: p.srcLang } : {}),
          ...(p.tgtLang ? { tgt_lang: p.tgtLang } : {}),
        });
      } else if (msg.task === 'text-classification') {
        const p = msg.payload as { text: string; topK?: number };
        result = await entry.pipe(p.text, { top_k: p.topK ?? 5 });
      } else if (msg.task === 'object-detection') {
        const p = msg.payload as { image?: string; imageUrl?: string; threshold?: number };
        result = await entry.pipe(p.image || p.imageUrl, { threshold: p.threshold ?? 0.45 });
      } else if (msg.task === 'image-classification') {
        const p = msg.payload as { image?: string; imageUrl?: string; topK?: number };
        result = await entry.pipe(p.image || p.imageUrl, { top_k: p.topK ?? 5 });
      } else if (msg.task === 'automatic-speech-recognition') {
        const p = msg.payload as { audio: Float32Array; language?: string };
        result = await entry.pipe(p.audio, {
          return_timestamps: false,
          ...(p.language ? { language: p.language } : {}),
        });
      } else {
        throw new Error(`Desteklenmeyen görev: ${msg.task}`);
      }

      self.postMessage({
        type: 'task-result',
        requestId: msg.requestId,
        modelId: msg.modelId,
        task: msg.task,
        device: entry.device,
        result,
        latencyMs: Math.max(1, Math.round(performance.now() - startMs)),
      });
    } catch (err) {
      const classified = classifyError(err);
      self.postMessage({
        type: 'error',
        requestId: msg.requestId,
        modelId: msg.modelId,
        code: classified.code,
        message: classified.message,
      });
    }
  }
});
