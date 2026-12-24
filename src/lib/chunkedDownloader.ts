import type {
  DeviceCapabilities,
  ModelDownloadPlan,
  ModelFilePlanItem,
  PreFlightReport,
} from '../types/tgai.ts';
import {
  DEFAULT_CHUNK_SIZE,
  getFileMeta,
  makeDefaultModelRecord,
  putStoredModel,
  upsertFileMeta,
  writeChunkAndMeta,
  type StoredFileMeta,
} from './idbModelStore.ts';

export interface DownloadProgressEvent {
  modelId: string;
  phase: 'checking' | 'downloading' | 'paused' | 'completed' | 'error';
  percent: number; // 0..100
  loadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  currentFile: string;
  fileIndex: number;
  fileCount: number;
  message?: string;
}

const activeControllers = new Map<string, AbortController>();

export function pauseModelDownload(modelId: string): boolean {
  const ctrl = activeControllers.get(modelId);
  if (!ctrl) return false;
  ctrl.abort();
  activeControllers.delete(modelId);
  return true;
}

export function isModelDownloading(modelId: string): boolean {
  return activeControllers.has(modelId);
}

/**
 * Evaluates exact storage, RAM, WebGPU buffer limit, and format compatibility BEFORE
 * downloading a single byte.
 */
export function runPreFlightCheck(
  plan: ModelDownloadPlan,
  capabilities: DeviceCapabilities | null,
): PreFlightReport {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (plan.gated) {
    blockers.push('Bu model kısıtlı (gated) bir depodur; token olmadan anonim olarak indirilemez.');
  }
  if (!plan.compatible) {
    blockers.push(
      plan.incompatibilityReasonTr ||
        'Bu modelin mimarisi veya dosya biçimi tarayıcıdaki Transformers.js çalışma zamanıyla uyumlu değil.',
    );
  }
  if (plan.files.length === 0 || plan.totalBytes === 0) {
    blockers.push('Model deposunda indirilebilir uyumlu ONNX ağırlık dosyası bulunamadı.');
  }

  // Leave a 20% headroom above raw file size for IndexedDB/browser metadata overhead
  const requiredBytes = Math.ceil(plan.totalBytes * 1.2);
  const quota = capabilities?.storageQuotaBytes ?? null;
  const usage = capabilities?.storageUsageBytes ?? null;
  const availableStorageBytes = quota !== null && usage !== null ? Math.max(0, quota - usage) : null;

  if (availableStorageBytes !== null && requiredBytes > availableStorageBytes) {
    blockers.push(
      `Yetersiz tarayıcı depolama alanı: ~${formatMb(requiredBytes)} gerekiyor, kullanılabilir alan ~${formatMb(availableStorageBytes)}.`,
    );
  }

  // WebGPU single-buffer limit check
  const maxWebGpuBufferBytes = capabilities?.maxBufferSizeBytes ?? null;
  let canLoadLikely = plan.compatible;

  if (capabilities?.hasWebGPU && maxWebGpuBufferBytes !== null && plan.largestFileBytes > maxWebGpuBufferBytes) {
    warnings.push(
      `En büyük ağırlık dosyası (${formatMb(plan.largestFileBytes)}) WebGPU tekil tampon sınırını (${formatMb(maxWebGpuBufferBytes)}) aşıyor. Yükleme sırasında bellek hatası oluşabilir.`,
    );
    canLoadLikely = false;
  }

  // Device RAM check (browsers expose coarse deviceMemory GB, e.g., 4 or 8)
  const deviceMemoryGb = capabilities?.deviceMemoryGb ?? null;
  const estimatedPeakRamMb = plan.estimatedPeakRamMb;
  if (deviceMemoryGb !== null) {
    // A single browser tab rarely sustains > ~45% of device RAM safely
    const safeTabBudgetMb = deviceMemoryGb * 1024 * 0.45;
    if (estimatedPeakRamMb > safeTabBudgetMb * 1.4) {
      warnings.push(
        `Bu modelin tahmini bellek ihtiyacı (~${estimatedPeakRamMb} MB) cihaz belleği (${deviceMemoryGb} GB RAM) için yüksek. Tarayıcı sekmesinde bellek yetersizliği yaşanabilir; daha küçük bir model önerilir.`,
      );
      canLoadLikely = false;
    } else if (estimatedPeakRamMb > safeTabBudgetMb) {
      warnings.push(
        `Orta-yüksek bellek kullanımı (~${estimatedPeakRamMb} MB). İndirme sonrasında diğer ağır sekmeleri kapatmanız önerilir.`,
      );
    }
  } else if (estimatedPeakRamMb > 1800) {
    warnings.push(
      `Bu model çok büyük (~${estimatedPeakRamMb} MB tahmini bellek). 64-bit masaüstü tarayıcıda bile yavaşlayabilir veya bellek sınırına takılabilir.`,
    );
    canLoadLikely = false;
  }

  if (plan.warningTr) {
    warnings.push(plan.warningTr);
  }

  return {
    canDownload: blockers.length === 0,
    canLoadLikely,
    requiredBytes,
    availableStorageBytes,
    storageUsageBytes: usage,
    estimatedPeakRamMb,
    deviceMemoryGb,
    maxWebGpuBufferBytes,
    blockers,
    warnings,
  };
}

function formatMb(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

function classifyDownloadError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  const lower = raw.toLowerCase();
  if (name === 'QuotaExceededError' || lower.includes('quota')) {
    return 'Tarayıcı depolama kotası doldu. Kullanmadığınız modelleri önbellekten silip tekrar deneyin.';
  }
  if (name === 'AbortError' || lower.includes('aborted')) {
    return 'İndirme duraklatıldı. Kaldığı yerden devam edebilirsiniz.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Ağ bağlantısı kesildi. Bağlantı geldiğinde "Devam Et" ile kaldığı yerden sürdürebilirsiniz.';
  }
  return `İndirme hatası: ${raw.slice(0, 220)}`;
}

async function downloadSingleFileChunked(params: {
  modelId: string;
  file: ModelFilePlanItem;
  signal: AbortSignal;
  onBytes: (deltaBytes: number, fileLoaded: number) => void;
}): Promise<number> {
  const { modelId, file, signal, onBytes } = params;
  const key = `${modelId}::${file.path}`;
  const existing = await getFileMeta(modelId, file.path);

  if (existing && existing.complete && existing.totalSize > 0) {
    onBytes(0, existing.totalSize);
    return existing.totalSize;
  }

  // Resume cleanly from last fully flushed chunk boundary (never corrupts partial chunk)
  const chunkSize = existing?.chunkSize || DEFAULT_CHUNK_SIZE;
  const completedChunks = existing && !existing.complete ? Math.max(0, existing.chunkCount) : 0;
  let resumeOffset = completedChunks * chunkSize;
  if (existing && existing.downloadedBytes < resumeOffset) {
    // Safety fallback if metadata mismatch
    resumeOffset = 0;
  }

  const headers: Record<string, string> = {};
  if (resumeOffset > 0 && file.size > 0 && resumeOffset < file.size) {
    headers['Range'] = `bytes=${resumeOffset}-`;
  } else if (resumeOffset >= file.size && file.size > 0 && existing) {
    await upsertFileMeta({ ...existing, complete: true, updatedAt: new Date().toISOString() });
    onBytes(0, file.size);
    return file.size;
  }

  const response = await fetch(file.url, { headers, signal });

  // Handle server ignoring Range header (200 instead of 206): restart cleanly from byte 0
  let actualStartOffset = resumeOffset;
  if (resumeOffset > 0 && response.status === 200) {
    actualStartOffset = 0;
  } else if (!response.ok && response.status !== 206) {
    if (response.status === 416 && file.size > 0 && existing) {
      await upsertFileMeta({ ...existing, complete: true, updatedAt: new Date().toISOString() });
      return file.size;
    }
    throw new Error(`HTTP ${response.status} (${file.path})`);
  }

  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const etag = response.headers.get('etag') || undefined;
  let totalSize = file.size;
  if (response.status === 206) {
    const cr = response.headers.get('content-range');
    const match = cr?.match(/bytes \d+-\d+\/(\d+)/);
    if (match) totalSize = Number(match[1]);
  } else {
    const cl = Number(response.headers.get('content-length') || 0);
    if (cl > 0) totalSize = cl;
  }

  if (!response.body) {
    throw new Error(`Akış gövdesi alınamadı (${file.path}).`);
  }

  const reader = response.body.getReader();
  const pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let chunkIndex = actualStartOffset === 0 ? 0 : completedChunks;
  let writtenBytes = actualStartOffset;
  let receivedBytes = actualStartOffset;

  const flush = async (force: boolean) => {
    while (pendingBytes >= chunkSize || (force && pendingBytes > 0)) {
      const targetLen = Math.min(chunkSize, pendingBytes);
      const out = new Uint8Array(targetLen);
      let pos = 0;
      while (pos < targetLen && pending.length > 0) {
        const head = pending[0];
        const need = targetLen - pos;
        if (head.byteLength <= need) {
          out.set(head, pos);
          pos += head.byteLength;
          pending.shift();
        } else {
          out.set(head.subarray(0, need), pos);
          pending[0] = head.subarray(need);
          pos += need;
        }
      }
      pendingBytes -= targetLen;
      writtenBytes += targetLen;
      const meta: StoredFileMeta = {
        key,
        modelId,
        path: file.path,
        url: file.url,
        contentType,
        totalSize: Math.max(totalSize, writtenBytes),
        downloadedBytes: writtenBytes,
        chunkSize,
        chunkCount: chunkIndex + 1,
        etag,
        complete: false,
        updatedAt: new Date().toISOString(),
      };
      await writeChunkAndMeta(meta, chunkIndex, out);
      chunkIndex++;
    }
  };

  try {
    while (true) {
      if (signal.aborted) {
        const abortErr = new Error('İndirme duraklatıldı.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        pending.push(value);
        pendingBytes += value.byteLength;
        receivedBytes += value.byteLength;
        onBytes(value.byteLength, receivedBytes);
        if (pendingBytes >= chunkSize) {
          await flush(false);
        }
      }
    }
    await flush(true);
  } catch (err) {
    // Cancel reader cleanly so no stray socket keeps streaming into memory
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    throw err;
  }

  await upsertFileMeta({
    key,
    modelId,
    path: file.path,
    url: file.url,
    contentType,
    totalSize: writtenBytes,
    downloadedBytes: writtenBytes,
    chunkSize,
    chunkCount: chunkIndex,
    etag,
    complete: true,
    updatedAt: new Date().toISOString(),
  });

  return writtenBytes;
}

/**
 * Downloads an entire model plan into IndexedDB chunks with:
 * - Pre-flight verification (storage quota, compatibility, gated check)
 * - Strict concurrency cap (1 large weight file at a time; max 2 tiny config files)
 * - Range-based resume
 * - Throttled progress reporting (~120ms min interval) so React UI stays responsive
 */
export async function downloadModelPlan(params: {
  plan: ModelDownloadPlan;
  capabilities: DeviceCapabilities | null;
  device: 'webgpu' | 'wasm';
  onProgress: (ev: DownloadProgressEvent) => void;
}): Promise<{ totalBytes: number; downloadedBytes: number }> {
  const { plan, capabilities, device, onProgress } = params;
  const modelId = plan.modelId;

  if (activeControllers.has(modelId)) {
    throw new Error('Bu model zaten indiriliyor.');
  }

  const preflight = runPreFlightCheck(plan, capabilities);
  if (!preflight.canDownload) {
    throw new Error(preflight.blockers.join(' '));
  }

  const ctrl = new AbortController();
  activeControllers.set(modelId, ctrl);

  const smallFiles = plan.files.filter((f) => !f.large);
  const largeFiles = plan.files.filter((f) => f.large);
  const orderedCount = plan.files.length;

  // Compute already-saved bytes for accurate initial resume progress
  let loadedTotal = 0;
  for (const f of plan.files) {
    const existing = await getFileMeta(modelId, f.path);
    if (existing) {
      loadedTotal += existing.complete
        ? existing.totalSize || f.size
        : Math.max(0, existing.chunkCount * existing.chunkSize);
    }
  }

  const startTs = performance.now();
  const startLoaded = loadedTotal;
  let lastEmitTs = 0;
  let completedFiles = 0;
  let currentFileLabel = plan.files[0]?.path || '';

  const emit = (phase: DownloadProgressEvent['phase'], force = false, message?: string) => {
    const now = performance.now();
    if (!force && now - lastEmitTs < 120) return;
    lastEmitTs = now;
    const elapsedSec = Math.max(0.1, (now - startTs) / 1000);
    const bytesSinceStart = Math.max(0, loadedTotal - startLoaded);
    const speed = bytesSinceStart / elapsedSec;
    const remaining = Math.max(0, plan.totalBytes - loadedTotal);
    const eta = speed > 1024 ? Math.ceil(remaining / speed) : null;
    const percent = plan.totalBytes > 0 ? Math.min(100, Math.round((loadedTotal / plan.totalBytes) * 100)) : 0;

    onProgress({
      modelId,
      phase,
      percent,
      loadedBytes: Math.min(loadedTotal, plan.totalBytes || loadedTotal),
      totalBytes: plan.totalBytes,
      speedBytesPerSec: speed,
      etaSeconds: eta,
      currentFile: currentFileLabel,
      fileIndex: Math.min(orderedCount, completedFiles + 1),
      fileCount: orderedCount,
      message,
    });
  };

  // Persist initial partial model record so UI immediately knows it exists
  await putStoredModel(
    makeDefaultModelRecord({
      modelId,
      task: plan.task || 'text-generation',
      pipelineTag: plan.pipelineTag,
      dtype: plan.selectedDtype,
      device,
      totalBytes: plan.totalBytes,
      downloadedBytes: loadedTotal,
      isComplete: false,
    }),
  );

  emit('downloading', true, 'Akışlı indirme başlatıldı...');

  try {
    // 1. Small config/tokenizer files with concurrency limit = 2
    const smallQueue = [...smallFiles];
    const runSmallWorker = async () => {
      while (smallQueue.length > 0) {
        const f = smallQueue.shift();
        if (!f) break;
        currentFileLabel = f.path;
        emit('downloading', true);
        await downloadSingleFileChunked({
          modelId,
          file: f,
          signal: ctrl.signal,
          onBytes: (delta) => {
            loadedTotal += delta;
            emit('downloading', false);
          },
        });
        completedFiles++;
        emit('downloading', true);
      }
    };
    await Promise.all([runSmallWorker(), runSmallWorker()]);

    // 2. Large ONNX weights & external data shards STRICTLY sequentially (concurrency = 1!)
    for (const f of largeFiles) {
      currentFileLabel = f.path;
      emit('downloading', true);
      await downloadSingleFileChunked({
        modelId,
        file: f,
        signal: ctrl.signal,
        onBytes: (delta) => {
          loadedTotal += delta;
          emit('downloading', false);
        },
      });
      completedFiles++;
      await putStoredModel(
        makeDefaultModelRecord({
          modelId,
          task: plan.task || 'text-generation',
          pipelineTag: plan.pipelineTag,
          dtype: plan.selectedDtype,
          device,
          totalBytes: plan.totalBytes,
          downloadedBytes: loadedTotal,
          isComplete: false,
        }),
      );
      emit('downloading', true);
    }

    await putStoredModel(
      makeDefaultModelRecord({
        modelId,
        task: plan.task || 'text-generation',
        pipelineTag: plan.pipelineTag,
        dtype: plan.selectedDtype,
        device,
        totalBytes: plan.totalBytes,
        downloadedBytes: Math.max(loadedTotal, plan.totalBytes),
        isComplete: true,
      }),
    );

    emit('completed', true, 'İndirme tamamlandı. Şimdi modeli güvenle belleğe yükleyebilirsiniz.');
    return { totalBytes: plan.totalBytes, downloadedBytes: Math.max(loadedTotal, plan.totalBytes) };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const message = classifyDownloadError(err);
    await putStoredModel(
      makeDefaultModelRecord({
        modelId,
        task: plan.task || 'text-generation',
        pipelineTag: plan.pipelineTag,
        dtype: plan.selectedDtype,
        device,
        totalBytes: plan.totalBytes,
        downloadedBytes: loadedTotal,
        isComplete: false,
      }),
    );
    emit(isAbort ? 'paused' : 'error', true, message);
    throw new Error(message);
  } finally {
    activeControllers.delete(modelId);
  }
}
