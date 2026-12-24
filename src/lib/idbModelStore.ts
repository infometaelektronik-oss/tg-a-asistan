import type { BrowserTask, CachedModelRecord } from '../types/tgai.ts';

const DB_NAME = 'tgai_model_chunks_v1';
const DB_VERSION = 1;
const STORE_MODELS = 'models';
const STORE_FILES = 'files';
const STORE_CHUNKS = 'chunks';

export const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB fixed chunks

export interface StoredFileMeta {
  key: string; // `${modelId}::${path}`
  modelId: string;
  path: string;
  url: string;
  contentType: string;
  totalSize: number;
  downloadedBytes: number;
  chunkSize: number;
  chunkCount: number;
  etag?: string;
  complete: boolean;
  updatedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Tarayıcıda IndexedDB depolama desteği kullanılamıyor.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MODELS)) {
        db.createObjectStore(STORE_MODELS, { keyPath: 'modelId' });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        const fileStore = db.createObjectStore(STORE_FILES, { keyPath: 'key' });
        fileStore.createIndex('modelId', 'modelId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        db.createObjectStore(STORE_CHUNKS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('IndexedDB açılamadı.'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB başka bir sekme tarafından kilitli.'));
    };
  });
  return dbPromise;
}

function makeFileKey(modelId: string, filePath: string): string {
  return `${modelId}::${filePath}`;
}

function makeChunkKey(modelId: string, filePath: string, chunkIndex: number): string {
  return `${modelId}::${filePath}::${chunkIndex}`;
}

export function extractModelAndPathFromUrl(urlStr: string): { modelId: string; path: string } | null {
  try {
    const u = new URL(urlStr, 'https://huggingface.co');
    // Match /{author}/{repo}/resolve/{revision}/{path...}
    const m = u.pathname.match(/^\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/);
    if (!m) return null;
    return {
      modelId: decodeURIComponent(m[1]),
      path: decodeURIComponent(m[2]),
    };
  } catch {
    return null;
  }
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB işlem hatası.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction hatası.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction iptal edildi.'));
  });
}

export async function getStoredModel(modelId: string): Promise<CachedModelRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_MODELS, 'readonly');
  const val = await idbReq(tx.objectStore(STORE_MODELS).get(modelId));
  return (val as CachedModelRecord) || null;
}

export async function putStoredModel(record: CachedModelRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_MODELS, 'readwrite');
  tx.objectStore(STORE_MODELS).put(record);
  await txDone(tx);
}

export async function listStoredModels(): Promise<CachedModelRecord[]> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_MODELS, 'readonly');
    const all = await idbReq(tx.objectStore(STORE_MODELS).getAll());
    return Array.isArray(all) ? (all as CachedModelRecord[]) : [];
  } catch {
    return [];
  }
}

export async function getFileMeta(modelId: string, filePath: string): Promise<StoredFileMeta | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_FILES, 'readonly');
  const val = await idbReq(tx.objectStore(STORE_FILES).get(makeFileKey(modelId, filePath)));
  return (val as StoredFileMeta) || null;
}

export async function listModelFiles(modelId: string): Promise<StoredFileMeta[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_FILES, 'readonly');
  const index = tx.objectStore(STORE_FILES).index('modelId');
  const all = await idbReq(index.getAll(modelId));
  return Array.isArray(all) ? (all as StoredFileMeta[]) : [];
}

export async function upsertFileMeta(meta: StoredFileMeta): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_FILES, 'readwrite');
  tx.objectStore(STORE_FILES).put(meta);
  await txDone(tx);
}

export async function writeChunkAndMeta(
  meta: StoredFileMeta,
  chunkIndex: number,
  data: Uint8Array,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_CHUNKS, STORE_FILES], 'readwrite');
  // Store exact slice copy ONLY if caller passes a view into a larger backing buffer
  const stored =
    data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
      ? data
      : data.slice();
  tx.objectStore(STORE_CHUNKS).put(stored, makeChunkKey(meta.modelId, meta.path, chunkIndex));
  tx.objectStore(STORE_FILES).put(meta);
  await txDone(tx);
}

export async function getChunk(modelId: string, filePath: string, chunkIndex: number): Promise<Uint8Array | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_CHUNKS, 'readonly');
  const val = await idbReq(tx.objectStore(STORE_CHUNKS).get(makeChunkKey(modelId, filePath, chunkIndex)));
  if (!val) return null;
  if (val instanceof Uint8Array) return val;
  if (val instanceof ArrayBuffer) return new Uint8Array(val);
  return null;
}

export async function deleteModelData(modelId: string): Promise<void> {
  const db = await openDb();
  const files = await listModelFiles(modelId);
  const tx = db.transaction([STORE_MODELS, STORE_FILES, STORE_CHUNKS], 'readwrite');
  const chunkStore = tx.objectStore(STORE_CHUNKS);
  const fileStore = tx.objectStore(STORE_FILES);
  for (const f of files) {
    for (let i = 0; i < f.chunkCount; i++) {
      chunkStore.delete(makeChunkKey(modelId, f.path, i));
    }
    fileStore.delete(f.key);
  }
  tx.objectStore(STORE_MODELS).delete(modelId);
  await txDone(tx);
}

export async function clearAllModelData(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_MODELS, STORE_FILES, STORE_CHUNKS], 'readwrite');
  tx.objectStore(STORE_MODELS).clear();
  tx.objectStore(STORE_FILES).clear();
  tx.objectStore(STORE_CHUNKS).clear();
  await txDone(tx);
}

/**
 * Reconstructs a streaming Web Response from IndexedDB chunks WITHOUT loading
 * the entire file into memory at once. Reads strictly one chunk (~4 MB) per pull().
 * Always attaches the exact Content-Length so downstream readers avoid reallocation.
 */
export async function matchStoredModelResponse(requestOrUrl: Request | string): Promise<Response | undefined> {
  const urlStr = typeof requestOrUrl === 'string' ? requestOrUrl : requestOrUrl.url;
  const parsed = extractModelAndPathFromUrl(urlStr);
  if (!parsed) return undefined;

  let meta: StoredFileMeta | null = null;
  try {
    meta = await getFileMeta(parsed.modelId, parsed.path);
  } catch {
    return undefined;
  }
  if (!meta || !meta.complete || meta.chunkCount <= 0) {
    return undefined;
  }

  let nextIdx = 0;
  const totalChunks = meta.chunkCount;
  const modelId = meta.modelId;
  const filePath = meta.path;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (nextIdx >= totalChunks) {
        controller.close();
        return;
      }
      try {
        const chunk = await getChunk(modelId, filePath, nextIdx++);
        if (!chunk) {
          controller.error(new Error(`Önbellekteki parça eksik: ${filePath} (#${nextIdx - 1})`));
          return;
        }
        controller.enqueue(chunk);
      } catch (err) {
        controller.error(err);
      }
    },
  });

  const headers = new Headers();
  headers.set('Content-Type', meta.contentType || 'application/octet-stream');
  if (meta.totalSize > 0) {
    headers.set('Content-Length', String(meta.totalSize));
  }
  return new Response(stream, { status: 200, statusText: 'OK', headers });
}

/**
 * Streams a Response straight into IndexedDB chunks (used when transformers.js itself
 * fetches a tiny auxiliary file like generation_config.json via env.customCache.put).
 */
export async function putResponseStreamToIdb(requestOrUrl: Request | string, response: Response): Promise<void> {
  const urlStr = typeof requestOrUrl === 'string' ? requestOrUrl : requestOrUrl.url;
  const parsed = extractModelAndPathFromUrl(urlStr);
  if (!parsed || !response.ok) return;

  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const cl = Number(response.headers.get('content-length') || 0);

  // Guard: skip caching gigantic unexpected blobs (> 100 MB) from implicit pipeline put();
  // large weights must go through chunkedDownloader with pre-flight quota check.
  if (cl > 100 * 1024 * 1024) {
    return;
  }

  if (!response.body) return;
  const reader = response.body.getReader();
  const pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let totalWritten = 0;
  let chunkIndex = 0;

  const flushChunk = async (force: boolean) => {
    while (pendingBytes >= DEFAULT_CHUNK_SIZE || (force && pendingBytes > 0)) {
      const targetLen = Math.min(DEFAULT_CHUNK_SIZE, pendingBytes);
      const out = new Uint8Array(targetLen);
      let offset = 0;
      while (offset < targetLen && pending.length > 0) {
        const head = pending[0];
        const needed = targetLen - offset;
        if (head.byteLength <= needed) {
          out.set(head, offset);
          offset += head.byteLength;
          pending.shift();
        } else {
          out.set(head.subarray(0, needed), offset);
          pending[0] = head.subarray(needed);
          offset += needed;
        }
      }
      pendingBytes -= targetLen;
      totalWritten += targetLen;
      const meta: StoredFileMeta = {
        key: makeFileKey(parsed.modelId, parsed.path),
        modelId: parsed.modelId,
        path: parsed.path,
        url: urlStr,
        contentType,
        totalSize: cl > 0 ? cl : totalWritten,
        downloadedBytes: totalWritten,
        chunkSize: DEFAULT_CHUNK_SIZE,
        chunkCount: chunkIndex + 1,
        complete: false,
        updatedAt: new Date().toISOString(),
      };
      await writeChunkAndMeta(meta, chunkIndex, out);
      chunkIndex++;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      pending.push(value);
      pendingBytes += value.byteLength;
      if (pendingBytes >= DEFAULT_CHUNK_SIZE) {
        await flushChunk(false);
      }
    }
  }
  await flushChunk(true);

  await upsertFileMeta({
    key: makeFileKey(parsed.modelId, parsed.path),
    modelId: parsed.modelId,
    path: parsed.path,
    url: urlStr,
    contentType,
    totalSize: totalWritten,
    downloadedBytes: totalWritten,
    chunkSize: DEFAULT_CHUNK_SIZE,
    chunkCount: chunkIndex,
    complete: true,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Web Cache API-compatible interface plugged directly into Transformers.js env.customCache
 * inside the Web Worker. Reads and writes strictly in 4 MB chunks.
 */
export function createIdbTransformersCache() {
  return {
    async match(request: Request | string): Promise<Response | undefined> {
      return matchStoredModelResponse(request);
    },
    async put(request: Request | string, response: Response): Promise<void> {
      try {
        await putResponseStreamToIdb(request, response);
      } catch (err) {
        // Never crash inference if opportunistic caching fails (e.g. quota reached)
        console.warn('TG AI IDB önbellek yazma uyarısı:', err);
      }
    },
  };
}

export async function getTotalIdbDownloadedBytes(modelId: string): Promise<{
  downloadedBytes: number;
  totalBytes: number;
  allComplete: boolean;
  fileCount: number;
}> {
  const files = await listModelFiles(modelId);
  if (files.length === 0) {
    return { downloadedBytes: 0, totalBytes: 0, allComplete: false, fileCount: 0 };
  }
  let downloadedBytes = 0;
  let totalBytes = 0;
  let allComplete = true;
  for (const f of files) {
    downloadedBytes += f.downloadedBytes || 0;
    totalBytes += f.totalSize || f.downloadedBytes || 0;
    if (!f.complete) allComplete = false;
  }
  return { downloadedBytes, totalBytes, allComplete, fileCount: files.length };
}

export function makeDefaultModelRecord(params: {
  modelId: string;
  task: BrowserTask;
  pipelineTag: string;
  dtype: string;
  device: 'webgpu' | 'wasm';
  totalBytes: number;
  downloadedBytes: number;
  isComplete: boolean;
}): CachedModelRecord {
  const now = new Date().toISOString();
  return {
    modelId: params.modelId,
    task: params.task,
    pipelineTag: params.pipelineTag,
    sizeBytes: params.downloadedBytes,
    downloadedBytes: params.downloadedBytes,
    totalBytes: params.totalBytes,
    isComplete: params.isComplete,
    dtype: params.dtype,
    device: params.device,
    downloadedAt: now,
    lastUsedAt: now,
    storageSource: 'idb_chunks',
  };
}
