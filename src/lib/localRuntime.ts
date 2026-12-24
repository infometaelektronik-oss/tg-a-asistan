import type {
  BrowserTask,
  CachedModelRecord,
  ComputePreference,
  DeviceCapabilities,
  LocalModelStatus,
  ModelDownloadPlan,
  PreFlightReport,
} from '../types/tgai.ts';
import {
  clearAllModelData,
  deleteModelData,
  getStoredModel,
  listStoredModels,
  putStoredModel,
} from './idbModelStore.ts';
import {
  downloadModelPlan,
  isModelDownloading,
  pauseModelDownload,
  runPreFlightCheck,
  type DownloadProgressEvent,
} from './chunkedDownloader.ts';

export interface RuntimeProgress {
  status: string;
  file?: string;
  progress?: number; // 0..100
  loaded?: number;
  total?: number;
  speedBytesPerSec?: number;
  etaSeconds?: number | null;
  fileIndex?: number;
  fileCount?: number;
}

export interface RuntimeSnapshot {
  status: LocalModelStatus;
  activeModelId: string | null;
  activeTask: BrowserTask | null;
  downloadingModelId: string | null;
  device: 'webgpu' | 'wasm' | null;
  dtype: string | null;
  progress: RuntimeProgress | null;
  errorMessage: string | null;
}

type Listener = (snap: RuntimeSnapshot) => void;

const CACHE_INDEX_KEY = 'tgai_cached_models_v1';

class LocalTransformersRuntime {
  private worker: Worker | null = null;
  private listeners = new Set<Listener>();
  private cachedSnapshot: CachedModelRecord[] = [];
  private snapshot: RuntimeSnapshot = {
    status: 'not_downloaded',
    activeModelId: null,
    activeTask: null,
    downloadingModelId: null,
    device: null,
    dtype: null,
    progress: null,
    errorMessage: null,
  };

  private pending = new Map<
    string,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      onDelta?: (text: string) => void;
      onProgress?: (info: RuntimeProgress) => void;
    }
  >();

  constructor() {
    this.cachedSnapshot = this.readLegacyIndex();
  }

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/transformersWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.addEventListener('message', (ev) => this.handleMessage(ev.data));
      this.worker.addEventListener('error', (err) => {
        this.recoverFromWorkerCrash(err.message || 'Yerel çalışma zamanı (Worker) çöktü veya bellek sınırını aştı.');
      });
      this.worker.addEventListener('messageerror', () => {
        this.recoverFromWorkerCrash('Çalışma zamanı ile iletişim bozuldu.');
      });
    }
    return this.worker;
  }

  private recoverFromWorkerCrash(message: string) {
    // Reject all in-flight promises cleanly so UI never hangs
    const crashErr = new Error(message);
    for (const entry of this.pending.values()) {
      entry.reject(crashErr);
    }
    this.pending.clear();
    try {
      this.worker?.terminate();
    } catch {
      // ignore
    }
    this.worker = null;
    this.setSnapshot({
      status: message.toLowerCase().includes('bellek') ? 'oom' : 'error',
      activeModelId: null,
      activeTask: null,
      progress: null,
      errorMessage: message,
    });
  }

  private setSnapshot(patch: Partial<RuntimeSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l(this.snapshot);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): RuntimeSnapshot {
    return this.snapshot;
  }

  private handleMessage(data: Record<string, unknown>) {
    const type = String(data.type || '');
    const reqId = typeof data.requestId === 'string' ? data.requestId : '';
    const entry = reqId ? this.pending.get(reqId) : undefined;

    if (type === 'progress') {
      const info = (data.info || {}) as RuntimeProgress;
      const pct = typeof info.progress === 'number' ? info.progress : undefined;
      this.setSnapshot({
        status: 'loading',
        activeModelId: String(data.modelId || this.snapshot.activeModelId || ''),
        progress: {
          status: String(info.status || 'loading'),
          file: info.file,
          progress: pct,
          loaded: info.loaded,
          total: info.total,
        },
        errorMessage: null,
      });
      entry?.onProgress?.(info);
      return;
    }

    if (type === 'loaded') {
      const modelId = String(data.modelId || '');
      const task = data.task as BrowserTask;
      const device = (data.device as 'webgpu' | 'wasm') || 'wasm';
      const dtype = String(data.dtype || 'q4');
      this.setSnapshot({
        status: 'ready',
        activeModelId: modelId,
        activeTask: task,
        device,
        dtype,
        progress: null,
        errorMessage: null,
      });
      void this.touchLastUsed(modelId, task, device, dtype);
      entry?.resolve({ modelId, task, device, dtype });
      if (reqId) this.pending.delete(reqId);
      return;
    }

    if (type === 'delta') {
      entry?.onDelta?.(String(data.text || ''));
      return;
    }

    if (type === 'done') {
      this.setSnapshot({ status: 'ready', progress: null });
      entry?.resolve({
        finalText: String(data.finalText || ''),
        device: data.device,
        latencyMs: Number(data.latencyMs || 0),
        tokensPerSec: typeof data.tokensPerSec === 'number' ? data.tokensPerSec : undefined,
      });
      if (reqId) this.pending.delete(reqId);
      return;
    }

    if (type === 'task-result') {
      this.setSnapshot({ status: 'ready', progress: null });
      const modelId = String(data.modelId || '');
      const task = data.task as BrowserTask;
      const device = (data.device as 'webgpu' | 'wasm') || 'wasm';
      void this.touchLastUsed(modelId, task, device, this.snapshot.dtype || 'q8');
      entry?.resolve({
        result: data.result,
        device,
        latencyMs: Number(data.latencyMs || 0),
      });
      if (reqId) this.pending.delete(reqId);
      return;
    }

    if (type === 'error') {
      const code = String(data.code || 'error');
      const message = String(data.message || 'Model işlemi başarısız oldu.');
      this.setSnapshot({
        status: code === 'oom' ? 'oom' : code === 'unsupported' ? 'unsupported' : 'error',
        progress: null,
        errorMessage: message,
      });
      entry?.reject(new Error(message));
      if (reqId) this.pending.delete(reqId);
      return;
    }

    if (type === 'unloaded') {
      if (!data.modelId || data.modelId === this.snapshot.activeModelId) {
        this.setSnapshot({
          status: this.snapshot.downloadingModelId ? 'downloading' : 'not_downloaded',
          activeModelId: null,
          activeTask: null,
          progress: null,
        });
      }
    }
  }

  async checkDevice(): Promise<DeviceCapabilities> {
    let hasWebGPU = false;
    let gpuName: string | null = null;
    let maxBufferSizeBytes: number | null = null;
    let maxStorageBufferBindingSizeBytes: number | null = null;

    try {
      const nav = navigator as Navigator & {
        gpu?: {
          requestAdapter: () => Promise<{
            info?: { device?: string; vendor?: string; description?: string };
            limits?: { maxBufferSize?: number; maxStorageBufferBindingSize?: number };
          } | null>;
        };
      };
      if (nav.gpu) {
        const adapter = await nav.gpu.requestAdapter();
        if (adapter) {
          hasWebGPU = true;
          gpuName = adapter.info?.description || adapter.info?.device || adapter.info?.vendor || 'WebGPU';
          maxBufferSizeBytes =
            typeof adapter.limits?.maxBufferSize === 'number' ? adapter.limits.maxBufferSize : null;
          maxStorageBufferBindingSizeBytes =
            typeof adapter.limits?.maxStorageBufferBindingSize === 'number'
              ? adapter.limits.maxStorageBufferBindingSize
              : null;
        }
      }
    } catch {
      hasWebGPU = false;
    }

    let storageQuotaBytes: number | null = null;
    let storageUsageBytes: number | null = null;
    try {
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        storageQuotaBytes = est.quota ?? null;
        storageUsageBytes = est.usage ?? null;
      }
    } catch {
      // ignore
    }

    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null;
    return {
      hasWebGPU,
      gpuName,
      maxBufferSizeBytes,
      maxStorageBufferBindingSizeBytes,
      deviceMemoryGb: mem,
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      storageQuotaBytes,
      storageUsageBytes,
      crossOriginIsolated: typeof self !== 'undefined' ? Boolean(self.crossOriginIsolated) : false,
      online: navigator.onLine,
    };
  }

  // --- STAGE 0: Pre-flight Download Plan (NO bytes downloaded yet!) ---
  async fetchDownloadPlan(params: {
    modelId: string;
    dtype?: string;
    devicePreference?: ComputePreference;
    capabilities?: DeviceCapabilities | null;
  }): Promise<{ plan: ModelDownloadPlan; preflight: PreFlightReport }> {
    const caps = params.capabilities ?? (await this.checkDevice());
    const effectiveDevice: 'webgpu' | 'wasm' =
      params.devicePreference === 'wasm'
        ? 'wasm'
        : params.devicePreference === 'webgpu'
          ? caps.hasWebGPU
            ? 'webgpu'
            : 'wasm'
          : caps.hasWebGPU
            ? 'webgpu'
            : 'wasm';

    const qs = new URLSearchParams({
      id: params.modelId,
      device: effectiveDevice,
      ...(params.dtype ? { dtype: params.dtype } : {}),
    });
    const res = await fetch(`/api/hf/model-plan?${qs.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.plan) {
      throw new Error(data.error || 'Model indirme planı alınamadı.');
    }
    const plan = data.plan as ModelDownloadPlan;
    const preflight = runPreFlightCheck(plan, caps);
    return { plan, preflight };
  }

  // --- STAGE 1: Streaming Chunked Download to IndexedDB (SEPARATE from RAM loading!) ---
  async downloadModel(params: {
    plan: ModelDownloadPlan;
    capabilities?: DeviceCapabilities | null;
    devicePreference?: ComputePreference;
    onProgress?: (ev: DownloadProgressEvent) => void;
  }): Promise<{ totalBytes: number; downloadedBytes: number }> {
    const caps = params.capabilities ?? (await this.checkDevice());
    const device: 'webgpu' | 'wasm' =
      params.devicePreference === 'wasm' ? 'wasm' : caps.hasWebGPU ? 'webgpu' : 'wasm';

    this.setSnapshot({
      status: 'downloading',
      downloadingModelId: params.plan.modelId,
      activeModelId: params.plan.modelId,
      activeTask: params.plan.task || 'text-generation',
      dtype: params.plan.selectedDtype,
      progress: { status: 'downloading', progress: 0, total: params.plan.totalBytes, loaded: 0 },
      errorMessage: null,
    });

    try {
      const result = await downloadModelPlan({
        plan: params.plan,
        capabilities: caps,
        device,
        onProgress: (ev) => {
          if (ev.phase === 'downloading') {
            this.setSnapshot({
              status: 'downloading',
              downloadingModelId: ev.modelId,
              activeModelId: ev.modelId,
              progress: {
                status: 'downloading',
                file: ev.currentFile,
                progress: ev.percent,
                loaded: ev.loadedBytes,
                total: ev.totalBytes,
                speedBytesPerSec: ev.speedBytesPerSec,
                etaSeconds: ev.etaSeconds,
                fileIndex: ev.fileIndex,
                fileCount: ev.fileCount,
              },
              errorMessage: null,
            });
          } else if (ev.phase === 'paused') {
            this.setSnapshot({
              status: 'paused',
              downloadingModelId: null,
              errorMessage: ev.message || 'İndirme duraklatıldı.',
            });
          } else if (ev.phase === 'completed') {
            this.setSnapshot({
              status: 'downloaded',
              downloadingModelId: null,
              progress: null,
              errorMessage: null,
            });
          } else if (ev.phase === 'error') {
            this.setSnapshot({
              status: 'error',
              downloadingModelId: null,
              errorMessage: ev.message || 'İndirme başarısız.',
            });
          }
          params.onProgress?.(ev);
        },
      });
      await this.syncCacheSizes();
      return result;
    } catch (err) {
      await this.syncCacheSizes();
      throw err;
    }
  }

  pauseDownload(modelId: string): boolean {
    return pauseModelDownload(modelId);
  }

  isDownloading(modelId: string): boolean {
    return isModelDownloading(modelId);
  }

  // --- STAGE 2: Load Model from IndexedDB into Worker RAM / WebGPU ---
  async loadModel(params: {
    modelId: string;
    task: BrowserTask;
    dtype?: string;
    devicePreference?: ComputePreference;
    estimatedPeakRamMb?: number;
    largestFileBytes?: number;
    autoDownloadIfMissing?: boolean;
    capabilities?: DeviceCapabilities | null;
    onProgress?: (info: RuntimeProgress) => void;
  }): Promise<{ modelId: string; task: BrowserTask; device: 'webgpu' | 'wasm'; dtype: string }> {
    if (
      this.snapshot.status === 'ready' &&
      this.snapshot.activeModelId === params.modelId &&
      this.snapshot.activeTask === params.task
    ) {
      return {
        modelId: params.modelId,
        task: params.task,
        device: this.snapshot.device || 'wasm',
        dtype: this.snapshot.dtype || 'q4',
      };
    }

    // Ensure model is downloaded first via safe chunked streaming (if requested)
    let resolvedDtype = params.dtype;
    let estimatedPeakRamMb = params.estimatedPeakRamMb;
    let largestFileBytes = params.largestFileBytes;

    const stored = await getStoredModel(params.modelId);
    if (stored?.isComplete && !resolvedDtype) {
      resolvedDtype = stored.dtype;
    }

    if (!stored?.isComplete && params.autoDownloadIfMissing !== false) {
      const { plan, preflight } = await this.fetchDownloadPlan({
        modelId: params.modelId,
        dtype: params.dtype,
        devicePreference: params.devicePreference,
        capabilities: params.capabilities,
      });
      if (!preflight.canDownload) {
        const msg = preflight.blockers.join(' ');
        this.setSnapshot({ status: 'unsupported', errorMessage: msg });
        throw new Error(msg);
      }
      resolvedDtype = plan.selectedDtype;
      estimatedPeakRamMb = plan.estimatedPeakRamMb;
      largestFileBytes = plan.largestFileBytes;
      await this.downloadModel({
        plan,
        capabilities: params.capabilities,
        devicePreference: params.devicePreference,
      });
    }

    const requestId = `load_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.setSnapshot({
      status: 'loading',
      activeModelId: params.modelId,
      activeTask: params.task,
      dtype: resolvedDtype || null,
      progress: { status: 'loading', file: 'Model belleğe yükleniyor...', progress: 15 },
      errorMessage: null,
    });

    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (val: unknown) => void,
        reject,
        onProgress: params.onProgress,
      });
      this.getWorker().postMessage({
        type: 'load',
        requestId,
        modelId: params.modelId,
        task: params.task,
        dtype: resolvedDtype,
        devicePreference: params.devicePreference || 'auto',
        estimatedPeakRamMb,
        largestFileBytes,
      });
    });
  }

  async generate(params: {
    modelId: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    maxNewTokens?: number | null;
    temperature?: number;
    topP?: number;
    onDelta?: (text: string) => void;
  }): Promise<{ finalText: string; device: 'webgpu' | 'wasm'; latencyMs: number; tokensPerSec?: number }> {
    const requestId = `gen_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.setSnapshot({
      status: 'running',
      activeModelId: params.modelId,
      errorMessage: null,
    });

    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (val: unknown) => void,
        reject,
        onDelta: params.onDelta,
      });
      this.getWorker().postMessage({
        type: 'generate',
        requestId,
        modelId: params.modelId,
        messages: params.messages,
        maxNewTokens:
          params.maxNewTokens && params.maxNewTokens > 0 ? Math.round(params.maxNewTokens) : null,
        temperature: params.temperature ?? 0.7,
        topP: params.topP ?? 0.9,
      });
    });
  }

  async runTask<T = unknown>(params: {
    modelId: string;
    task: BrowserTask;
    payload: unknown;
    dtype?: string;
    devicePreference?: ComputePreference;
    onProgress?: (info: RuntimeProgress) => void;
  }): Promise<{ result: T; device: 'webgpu' | 'wasm'; latencyMs: number }> {
    // Ensure downloaded cleanly first
    const stored = await getStoredModel(params.modelId);
    if (!stored?.isComplete) {
      await this.loadModel({
        modelId: params.modelId,
        task: params.task,
        dtype: params.dtype,
        devicePreference: params.devicePreference,
        autoDownloadIfMissing: true,
      });
    }

    const requestId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.setSnapshot({
      status: 'running',
      activeModelId: params.modelId,
      activeTask: params.task,
      errorMessage: null,
    });

    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (val: unknown) => void,
        reject,
        onProgress: params.onProgress,
      });
      this.getWorker().postMessage({
        type: 'run-task',
        requestId,
        modelId: params.modelId,
        task: params.task,
        payload: params.payload,
        dtype: stored?.dtype || params.dtype,
        devicePreference: params.devicePreference,
      });
    });
  }

  stop() {
    this.worker?.postMessage({ type: 'stop' });
  }

  unload(modelId?: string) {
    this.worker?.postMessage({ type: 'unload', modelId });
  }

  // --- SAFE Metadata-Only Model Index (ZERO clone().arrayBuffer() OOM crash!) ---
  private readLegacyIndex(): CachedModelRecord[] {
    try {
      const raw = localStorage.getItem(CACHE_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as CachedModelRecord[]) : [];
    } catch {
      return [];
    }
  }

  private saveLegacyIndex(list: CachedModelRecord[]) {
    this.cachedSnapshot = list;
    try {
      localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(list));
    } catch {
      // ignore quota errors
    }
  }

  getCachedIndex(): CachedModelRecord[] {
    return this.cachedSnapshot;
  }

  private async touchLastUsed(modelId: string, task: BrowserTask, device: 'webgpu' | 'wasm', dtype: string) {
    try {
      const existing = await getStoredModel(modelId);
      if (existing) {
        await putStoredModel({ ...existing, task, device, dtype, lastUsedAt: new Date().toISOString() });
        await this.syncCacheSizes();
      }
    } catch {
      // ignore
    }
  }

  /**
   * Reads model sizes STRICTLY from IndexedDB metadata and HTTP Content-Length headers.
   * NEVER calls response.clone().arrayBuffer() (which caused full-RAM tab crashes!).
   */
  async syncCacheSizes(): Promise<CachedModelRecord[]> {
    const idbModels = await listStoredModels();
    const map = new Map<string, CachedModelRecord>();

    for (const m of idbModels) {
      map.set(m.modelId, m);
    }

    // Also inspect any legacy Cache API entries strictly via Content-Length headers only
    try {
      if ('caches' in window) {
        const cacheNames = await caches.keys();
        const sizeMap = new Map<string, number>();
        for (const name of cacheNames) {
          if (!name.includes('transformers')) continue;
          const cache = await caches.open(name);
          const requests = await cache.keys();
          for (const req of requests) {
            const match = req.url.match(/huggingface\.co\/([^/]+\/[^/]+)\//);
            if (!match) continue;
            const repoId = decodeURIComponent(match[1]);
            const resp = await cache.match(req);
            const len = Number(resp?.headers.get('content-length') || 0);
            if (len > 0) {
              sizeMap.set(repoId, (sizeMap.get(repoId) || 0) + len);
            }
          }
        }
        for (const [repoId, bytes] of sizeMap.entries()) {
          if (!map.has(repoId)) {
            map.set(repoId, {
              modelId: repoId,
              task: 'text-generation',
              pipelineTag: 'eski önbellek',
              sizeBytes: bytes,
              downloadedBytes: bytes,
              totalBytes: bytes,
              isComplete: true,
              dtype: 'onnx',
              device: 'wasm',
              downloadedAt: new Date().toISOString(),
              lastUsedAt: new Date().toISOString(),
              storageSource: 'cache_api',
            });
          }
        }
      }
    } catch {
      // ignore Cache API errors
    }

    const combined = Array.from(map.values()).sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
    this.saveLegacyIndex(combined);
    return combined;
  }

  async deleteCachedModel(modelId: string): Promise<void> {
    this.pauseDownload(modelId);
    this.unload(modelId);
    try {
      await deleteModelData(modelId);
    } catch {
      // ignore
    }
    try {
      if ('caches' in window) {
        const cacheNames = await caches.keys();
        for (const name of cacheNames) {
          if (!name.includes('transformers')) continue;
          const cache = await caches.open(name);
          const requests = await cache.keys();
          for (const req of requests) {
            if (req.url.includes(`/${modelId}/`) || decodeURIComponent(req.url).includes(`/${modelId}/`)) {
              await cache.delete(req);
            }
          }
        }
      }
    } catch {
      // ignore
    }
    await this.syncCacheSizes();
  }

  async clearAllCachedModels(): Promise<void> {
    if (this.snapshot.downloadingModelId) {
      this.pauseDownload(this.snapshot.downloadingModelId);
    }
    this.unload();
    try {
      await clearAllModelData();
    } catch {
      // ignore
    }
    try {
      if ('caches' in window) {
        const cacheNames = await caches.keys();
        for (const name of cacheNames) {
          if (name.includes('transformers')) {
            await caches.delete(name);
          }
        }
      }
    } catch {
      // ignore
    }
    this.saveLegacyIndex([]);
  }
}

export const localRuntime = new LocalTransformersRuntime();

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export async function decodeAudioFileTo16kPcm(file: File): Promise<Float32Array> {
  const arrayBuf = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx({ sampleRate: 16000 });
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf);
    if (decoded.numberOfChannels === 1) {
      return decoded.getChannelData(0).slice();
    }
    const len = decoded.length;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const data = decoded.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        mono[i] += data[i] / decoded.numberOfChannels;
      }
    }
    return mono;
  } finally {
    await ctx.close();
  }
}
