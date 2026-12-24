import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import JSZip from 'jszip';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import type { EngineId, TaskCategory } from './src/types/tgai.ts';
import { logStructured, sameOriginGuard } from './server/security.ts';
import { storageManager } from './server/storage.ts';
import { discoverBrowserModels, discoverHostedModels, getHuggingFaceModelDetail, getModelDownloadPlan, searchHuggingFaceModels } from './server/huggingface.ts';
import { downloadManager } from './server/downloads.ts';
import {
  buildColabHeaders,
  clearColabSession,
  ColabConnectionSchema,
  discoverColabModels,
  getEnvColabApiKey,
  getSavedColabSession,
  isEnvColabKeyConfigured,
  resolveColabCredentials,
  saveColabSession,
  validateColabBaseUrl,
  type ColabModelCategory,
} from './server/colab.ts';
import {
  probeAllEngines,
  routeTask,
  runHfTaskInference,
  runMultimodalAnalysis,
  streamChatWithEngine,
  type EngineRuntimeConfig,
} from './server/engines.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json({ limit: '12mb' }));
app.use('/api', sameOriginGuard);

// Multer upload handler (strictly capped at 25MB per request)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

const EngineConfigSchema = z.object({
  allowPaidApis: z.boolean().default(false),
  allowGeminiFallback: z.boolean().default(false),
  allowHfRouter: z.boolean().default(true),
});

function parseEngineConfig(raw: unknown): EngineRuntimeConfig {
  const parsed = EngineConfigSchema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  return {
    allowPaidApis: false,
    allowGeminiFallback: false,
    allowHfRouter: true,
  };
}

// --- Health Check (Cloud Run) ---
app.get('/api/health', async (_req, res) => {
  const storage = await storageManager.getInfo();
  res.json({
    ok: true,
    service: 'tg-ai',
    timestamp: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    nodeVersion: process.version,
    storage,
    env: {
      hasHfToken: Boolean((process.env.HF_TOKEN || '').trim()),
      hasGeminiKey: Boolean((process.env.GEMINI_API_KEY || '').trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    },
  });
});

// --- Storage & Files ---
app.get('/api/storage', async (_req, res) => {
  const info = await storageManager.getInfo();
  res.json(info);
});

app.post('/api/storage/quota', (req, res) => {
  const schema = z.object({ quotaMb: z.number().min(64).max(102400) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçerli bir kota değeri (MB) girin.' });
    return;
  }
  storageManager.setQuotaBytes(parsed.data.quotaMb * 1024 * 1024);
  res.json({ ok: true, quotaBytes: storageManager.getQuotaBytes() });
});

app.get('/api/files', (req, res) => {
  const cat = typeof req.query.category === 'string' ? req.query.category : undefined;
  const allowedCats = ['model', 'upload', 'image', 'audio', 'video', 'export'];
  const validCat = cat && allowedCats.includes(cat) ? (cat as 'model' | 'upload' | 'image' | 'audio' | 'video' | 'export') : undefined;
  res.json({ files: storageManager.listFiles(validCat) });
});

app.post('/api/files/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Yüklenecek dosya seçilmedi.' });
      return;
    }
    const rawCat = String(req.body?.category || 'upload');
    const allowedCats = ['model', 'upload', 'image', 'audio', 'video', 'export'];
    const category = allowedCats.includes(rawCat)
      ? (rawCat as 'model' | 'upload' | 'image' | 'audio' | 'video' | 'export')
      : 'upload';
    const saved = await storageManager.saveBuffer({
      name: req.file.originalname,
      category,
      mimeType: req.file.mimetype || 'application/octet-stream',
      buffer: req.file.buffer,
    });
    res.status(201).json({ file: saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Dosya yüklenemedi.' });
  }
});

app.get('/api/files/:id/download', (req, res) => {
  const opened = storageManager.openReadStream(req.params.id);
  if (!opened) {
    res.status(404).json({ error: 'Dosya bulunamadı.' });
    return;
  }
  res.setHeader('Content-Type', opened.record.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${opened.record.name.replace(/"/g, '')}"`);
  res.setHeader('Content-Length', String(opened.record.sizeBytes));
  opened.stream.pipe(res);
});

app.delete('/api/files/:id', async (req, res) => {
  const deleted = await storageManager.deleteFile(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Dosya bulunamadı.' });
    return;
  }
  res.json({ ok: true });
});

// --- Hugging Face Live Hub API ---
app.get('/api/hf/models', async (req, res) => {
  try {
    const sortRaw = String(req.query.sort || 'downloads');
    const sort = ['downloads', 'likes', 'lastModified', 'trendingScore', 'createdAt'].includes(sortRaw)
      ? (sortRaw as 'downloads' | 'likes' | 'lastModified' | 'trendingScore' | 'createdAt')
      : 'downloads';
    const result = await searchHuggingFaceModels({
      search: typeof req.query.search === 'string' ? req.query.search : '',
      category: (typeof req.query.category === 'string' ? req.query.category : 'all') as TaskCategory,
      format: typeof req.query.format === 'string' ? req.query.format : 'all',
      license: typeof req.query.license === 'string' ? req.query.license : 'all',
      browserOnly: req.query.browserOnly === 'true',
      hostedOnly: req.query.hostedOnly === 'true',
      sort,
      limit: Number(req.query.limit || 20),
      offset: Number(req.query.offset || 0),
    });
    res.json(result);
  } catch (err) {
    logStructured('warn', 'hf_search_error', { error: String(err) });
    res.status(502).json({ error: err instanceof Error ? err.message : 'Hugging Face API erişim hatası.' });
  }
});

app.get('/api/hf/browser-models', async (req, res) => {
  try {
    const task = typeof req.query.task === 'string' ? req.query.task : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const limit = Number(req.query.limit || 30);
    const models = await discoverBrowserModels({ task, search, limit });
    res.json({ models, totalReturned: models.length, source: 'huggingface-hub-transformersjs-live' });
  } catch (err) {
    logStructured('warn', 'hf_browser_discover_error', { error: String(err) });
    res.status(502).json({ error: err instanceof Error ? err.message : 'Tarayıcı modelleri keşfedilemedi.' });
  }
});

app.get('/api/hf/model-plan', async (req, res) => {
  try {
    const repoId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!repoId) {
      res.status(400).json({ error: 'Model kimliği (id) gerekli.' });
      return;
    }
    const dtype = typeof req.query.dtype === 'string' ? req.query.dtype.trim() : undefined;
    const deviceRaw = typeof req.query.device === 'string' ? req.query.device : 'auto';
    const device = deviceRaw === 'webgpu' || deviceRaw === 'wasm' ? deviceRaw : 'auto';
    const plan = await getModelDownloadPlan({ repoId, preferredDtype: dtype || undefined, device });
    res.json({ plan });
  } catch (err) {
    logStructured('warn', 'hf_model_plan_error', { error: String(err) });
    res.status(502).json({ error: err instanceof Error ? err.message : 'Model indirme planı alınamadı.' });
  }
});

app.get('/api/hf/hosted-models', async (req, res) => {
  try {
    const task = typeof req.query.task === 'string' ? req.query.task : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const limit = Number(req.query.limit || 24);
    const models = await discoverHostedModels({ task, search, limit });
    res.json({ models, totalReturned: models.length, source: 'huggingface-hub-transformersjs-live' });
  } catch (err) {
    logStructured('warn', 'hf_hosted_discover_error', { error: String(err) });
    res.status(502).json({ error: err instanceof Error ? err.message : 'Model keşfi başarısız.' });
  }
});

app.get('/api/hf/detail', async (req, res) => {
  const repoId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
  if (!repoId) {
    res.status(400).json({ error: 'Model kimliği (id) gerekli.' });
    return;
  }
  try {
    const detail = await getHuggingFaceModelDetail(repoId);
    res.json({ model: detail });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Model ayrıntıları alınamadı.' });
  }
});

// --- Real Download Queue ---
app.get('/api/downloads', (_req, res) => {
  res.json({ jobs: downloadManager.listJobs() });
});

app.post('/api/downloads/start', async (req, res) => {
  const schema = z.object({
    modelId: z.string().min(1).max(200),
    filename: z.string().min(1).max(260),
    expectedSizeBytes: z.number().min(0).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz indirme parametreleri.' });
    return;
  }
  try {
    const job = await downloadManager.startDownload(parsed.data);
    res.status(201).json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'İndirme başlatılamadı.' });
  }
});

app.post('/api/downloads/:id/pause', (req, res) => {
  try {
    res.json({ job: downloadManager.pauseDownload(req.params.id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Duraklatılamadı.' });
  }
});

app.post('/api/downloads/:id/resume', (req, res) => {
  try {
    res.json({ job: downloadManager.resumeDownload(req.params.id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Devam ettirilemedi.' });
  }
});

app.post('/api/downloads/:id/cancel', (req, res) => {
  try {
    res.json({ job: downloadManager.cancelDownload(req.params.id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'İptal edilemedi.' });
  }
});

app.delete('/api/downloads/:id', async (req, res) => {
  const deleted = await downloadManager.deleteDownload(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Görev bulunamadı.' });
    return;
  }
  res.json({ ok: true });
});

// --- Engines & Smart Router ---
app.post('/api/engines/status', async (req, res) => {
  try {
    const config = parseEngineConfig(req.body?.config);
    const engines = await probeAllEngines(config);
    res.json({
      engines,
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Sağlayıcı kontrolü başarısız.' });
  }
});

app.post('/api/router/decide', async (req, res) => {
  const schema = z.object({
    task: z.string().min(1).max(60),
    requestedModelId: z.string().max(200).optional(),
    requestedEngineId: z.string().max(60).optional(),
    autoRouting: z.boolean().default(true),
    config: z.unknown().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz yönlendirme isteği.' });
    return;
  }
  const config = parseEngineConfig(parsed.data.config);
  const { decision, engines } = await routeTask({
    task: parsed.data.task,
    requestedModelId: parsed.data.requestedModelId,
    requestedEngineId: parsed.data.requestedEngineId as EngineId | undefined,
    autoRouting: parsed.data.autoRouting,
    config,
  });
  res.json({ decision, engines });
});

// --- Chat (SSE Streaming) ---
app.post('/api/chat', async (req, res) => {
  const schema = z.object({
    task: z.string().default('chat'),
    messages: z.array(
      z.object({
        role: z.enum(['user', 'assistant', 'system']),
        content: z.string().max(50000),
      }),
    ).min(1).max(80),
    systemPrompt: z.string().max(4000).optional(),
    requestedModelId: z.string().max(200).optional(),
    requestedEngineId: z.string().max(60).optional(),
    autoRouting: z.boolean().default(true),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    topK: z.number().min(1).max(100).optional(),
    maxTokens: z.number().min(0).max(131072).nullable().optional(),
    attachment: z.object({
      name: z.string().max(200),
      mimeType: z.string().max(100),
      dataBase64: z.string().max(10_000_000),
    }).optional(),
    config: z.unknown().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz sohbet isteği.' });
    return;
  }

  const startMs = Date.now();
  const config = parseEngineConfig(parsed.data.config);
  const { decision, engines } = await routeTask({
    task: parsed.data.task,
    requestedModelId: parsed.data.requestedModelId,
    requestedEngineId: parsed.data.requestedEngineId as EngineId | undefined,
    autoRouting: parsed.data.autoRouting,
    config,
  });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (!decision.selectedEngineId || !decision.selectedModelId) {
    sendEvent('meta', {
      decision,
      latencyMs: Date.now() - startMs,
    });
    sendEvent('error', {
      message: decision.errorTr || 'Aktif ve onaylı bir çıkarım motoru bulunamadı.',
    });
    res.end();
    return;
  }

  const engine = engines.find((e) => e.id === decision.selectedEngineId);
  if (!engine) {
    sendEvent('error', { message: 'Seçilen motor örneği bulunamadı.' });
    res.end();
    return;
  }

  sendEvent('meta', { decision });

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  try {
    let emitted = 0;
    let activeProvider: string | undefined = decision.selectedProvider || undefined;
    let activeFallbackNote: string | undefined = decision.fallbackReasonTr || undefined;
    for await (const chunk of streamChatWithEngine({
      engine,
      modelId: decision.selectedModelId,
      messages: parsed.data.messages,
      systemPrompt: parsed.data.systemPrompt,
      temperature: parsed.data.temperature,
      topP: parsed.data.topP,
      maxTokens:
        parsed.data.maxTokens && parsed.data.maxTokens > 0
          ? Math.round(parsed.data.maxTokens)
          : undefined,
      attachment: parsed.data.attachment,
      signal: abortController.signal,
    })) {
      if (chunk.provider || chunk.fallbackNote) {
        if (chunk.provider) activeProvider = chunk.provider;
        if (chunk.fallbackNote) activeFallbackNote = chunk.fallbackNote;
        sendEvent('provider', {
          provider: activeProvider,
          fallbackNote: activeFallbackNote,
        });
      }
      if (chunk.text) {
        emitted += chunk.text.length;
        sendEvent('delta', { text: chunk.text });
      }
    }
    sendEvent('done', {
      latencyMs: Date.now() - startMs,
      modelId: decision.selectedModelId,
      engineId: decision.selectedEngineId,
      engineName: decision.selectedEngineName,
      provider: activeProvider,
      hardware: decision.hardware,
      fallbackUsed: Boolean(decision.fallbackUsed || activeFallbackNote),
      fallbackReasonTr: activeFallbackNote || null,
      chars: emitted,
    });
  } catch (err) {
    if (!abortController.signal.aborted) {
      sendEvent('error', {
        message: err instanceof Error ? err.message : 'Yanıt akışı sırasında hata oluştu.',
        latencyMs: Date.now() - startMs,
      });
    }
  } finally {
    res.end();
  }
});

// --- Hugging Face Direct Task Inference (Classification, Summarization, Embedding) ---
app.post('/api/hf/task', async (req, res) => {
  const schema = z.object({
    modelId: z.string().min(1).max(200),
    task: z.enum(['classification', 'summarization', 'embedding']),
    input: z.string().min(1).max(20000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz görev isteği.' });
    return;
  }
  const startMs = Date.now();
  const result = await runHfTaskInference({
    modelId: parsed.data.modelId,
    task: parsed.data.task,
    input: parsed.data.input,
  });
  if (!result.ok) {
    res.status(result.status).json({
      ok: false,
      error: result.error,
      latencyMs: Date.now() - startMs,
    });
    return;
  }
  res.json({
    ok: true,
    modelId: parsed.data.modelId,
    task: parsed.data.task,
    provider: result.provider,
    data: result.data,
    latencyMs: Date.now() - startMs,
  });
});

// --- Coding Center: Real ZIP Export ---
app.post('/api/code/export-zip', async (req, res) => {
  const schema = z.object({
    projectName: z.string().min(1).max(100),
    files: z.array(
      z.object({
        path: z.string().min(1).max(200),
        content: z.string().max(300000),
      }),
    ).min(1).max(100),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'ZIP dışa aktarma verileri geçersiz.' });
    return;
  }
  try {
    const zip = new JSZip();
    for (const file of parsed.data.files) {
      const cleanPath = file.path.replace(/^\/+/, '').replace(/\.\./g, '_');
      if (cleanPath) {
        zip.file(cleanPath, file.content);
      }
    }
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const safeName = parsed.data.projectName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'tg-ai-proje';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.zip"`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'ZIP oluşturulamadı.' });
  }
});

// --- Media: Multimodal Analysis (Image / Audio / Video Frame) ---
app.post('/api/media/analyze', async (req, res) => {
  const schema = z.object({
    kind: z.enum(['image', 'audio', 'video']),
    prompt: z.string().min(1).max(4000),
    mimeType: z.string().min(3).max(100),
    dataBase64: z.string().min(10).max(12_000_000),
    requestedModelId: z.string().max(200).optional(),
    requestedEngineId: z.string().max(60).optional(),
    autoRouting: z.boolean().default(true),
    config: z.unknown().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz analiz isteği.' });
    return;
  }

  const startMs = Date.now();
  const taskMap = {
    image: 'image-understanding',
    audio: 'audio-analysis',
    video: 'video-understanding',
  };
  const config = parseEngineConfig(parsed.data.config);
  const { decision, engines } = await routeTask({
    task: taskMap[parsed.data.kind],
    requestedModelId: parsed.data.requestedModelId,
    requestedEngineId: parsed.data.requestedEngineId as EngineId | undefined,
    autoRouting: parsed.data.autoRouting,
    config,
  });

  if (!decision.selectedEngineId || !decision.selectedModelId) {
    res.status(503).json({
      status: 'unavailable',
      decision,
      error: decision.errorTr || 'Bu medya analiz görevi için hazır bir motor bulunamadı.',
    });
    return;
  }

  const engine = engines.find((e) => e.id === decision.selectedEngineId)!;
  try {
    const text = await runMultimodalAnalysis({
      engine,
      modelId: decision.selectedModelId,
      prompt: parsed.data.prompt,
      mimeType: parsed.data.mimeType,
      dataBase64: parsed.data.dataBase64,
      systemPrompt: 'Türkçe, teknik açıdan net ve yapılandırılmış bir analiz üret.',
    });
    res.json({
      status: 'completed',
      text,
      decision,
      latencyMs: Date.now() - startMs,
    });
  } catch (err) {
    res.status(502).json({
      status: 'error',
      decision,
      error: err instanceof Error ? err.message : 'Analiz tamamlanamadı.',
      latencyMs: Date.now() - startMs,
    });
  }
});

// --- Media: Image Generation (Hugging Face Hosted text-to-image — honest status) ---
app.post('/api/media/image', async (req, res) => {
  const schema = z.object({
    prompt: z.string().min(1).max(2000),
    modelId: z.string().max(200).optional(),
    operation: z.enum(['text-to-image', 'image-to-image']).default('text-to-image'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz görsel üretim parametreleri.' });
    return;
  }

  const startMs = Date.now();
  let modelId = (parsed.data.modelId || '').trim();
  if (!modelId) {
    try {
      const live = await discoverHostedModels({ task: 'text-to-image', limit: 6 });
      modelId = live[0]?.id || '';
    } catch {
      modelId = '';
    }
  }
  if (!modelId) {
    res.status(503).json({
      status: 'unavailable',
      error: 'Şu anda Hugging Face üzerinde canlı barındırılan text-to-image modeli bulunamadı.',
    });
    return;
  }

  const result = await runHfTaskInference({
    modelId,
    task: 'image-generation',
    input: parsed.data.prompt,
  });

  if (!result.ok) {
    res.status(result.status).json({
      status: result.status === 401 || result.status === 402 || result.status === 503 ? 'unavailable' : 'error',
      modelId,
      error: result.error,
      latencyMs: Date.now() - startMs,
    });
    return;
  }

  if (Buffer.isBuffer(result.data)) {
    const ext = result.contentType.includes('jpeg') ? 'jpg' : result.contentType.includes('webp') ? 'webp' : 'png';
    const saved = await storageManager.saveBuffer({
      name: `tgai_${Date.now()}.${ext}`,
      category: 'image',
      mimeType: result.contentType,
      buffer: result.data,
    });
    res.json({
      status: 'completed',
      modelId,
      provider: result.provider,
      imageDataUrl: `data:${result.contentType};base64,${result.data.toString('base64')}`,
      file: saved,
      latencyMs: Date.now() - startMs,
      message: 'Görsel Hugging Face üzerinden gerçek olarak üretildi.',
    });
    return;
  }

  res.status(502).json({
    status: 'error',
    modelId,
    error: 'Sağlayıcıdan beklenmeyen yanıt formatı alındı.',
    latencyMs: Date.now() - startMs,
  });
});

// --- Media: Audio (Hugging Face Hosted STT / TTS — honest status) ---
app.post('/api/media/audio', async (req, res) => {
  const schema = z.object({
    operation: z.enum(['speech-to-text', 'text-to-speech', 'audio-generation']),
    text: z.string().max(5000).optional(),
    modelId: z.string().max(200).optional(),
    mimeType: z.string().max(100).optional(),
    audioBase64: z.string().max(12_000_000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz ses işlemi isteği.' });
    return;
  }

  const startMs = Date.now();
  const taskMap = {
    'speech-to-text': 'automatic-speech-recognition',
    'text-to-speech': 'text-to-speech',
    'audio-generation': 'text-to-audio',
  } as const;

  let modelId = (parsed.data.modelId || '').trim();
  if (!modelId) {
    try {
      const live = await discoverHostedModels({ task: taskMap[parsed.data.operation], limit: 6 });
      modelId = live[0]?.id || '';
    } catch {
      modelId = '';
    }
  }
  if (!modelId) {
    res.status(503).json({
      status: 'unavailable',
      error: `Hugging Face üzerinde "${parsed.data.operation}" görevi için canlı barındırılan ücretsiz bir sağlayıcı bulunamadı.`,
    });
    return;
  }

  if (parsed.data.operation === 'speech-to-text') {
    if (!parsed.data.audioBase64) {
      res.status(400).json({ error: 'Konuşmayı metne dönüştürmek için ses dosyası yükleyin.' });
      return;
    }
    const buf = Buffer.from(parsed.data.audioBase64, 'base64');
    const result = await runHfTaskInference({
      modelId,
      task: 'speech-to-text',
      input: buf,
      contentType: parsed.data.mimeType || 'audio/wav',
    });
    if (!result.ok) {
      res.status(result.status).json({
        status: result.status === 401 || result.status === 402 || result.status === 503 ? 'unavailable' : 'error',
        modelId,
        error: result.error,
        latencyMs: Date.now() - startMs,
      });
      return;
    }
    const out = result.data as { text?: string };
    res.json({
      status: 'completed',
      modelId,
      provider: result.provider,
      text: typeof out?.text === 'string' ? out.text : JSON.stringify(result.data),
      latencyMs: Date.now() - startMs,
    });
    return;
  }

  res.status(503).json({
    status: 'unavailable',
    modelId,
    error: 'Hugging Face üzerinde bu ses üretim işlemi için doğrudan ücretsiz barındırılan API uç noktası doğrulanamadı.',
  });
});

// --- Media: Video (Honest check for live HF hosted video models) ---
app.post('/api/media/video', async (req, res) => {
  const schema = z.object({
    operation: z.enum(['text-to-video', 'image-to-video']),
    prompt: z.string().min(1).max(2000),
    modelId: z.string().max(200).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz video isteği.' });
    return;
  }

  try {
    const live = await discoverHostedModels({ task: parsed.data.operation, limit: 4 });
    if (live.length === 0) {
      res.status(503).json({
        status: 'unavailable',
        error: `Hugging Face üzerinde "${parsed.data.operation}" için canlı barındırılan ücretsiz bir sağlayıcı şu anda bulunmuyor. Video dosyası yükleyip "Video & Kare Analizi" sekmesini kullanabilirsiniz.`,
      });
      return;
    }
    res.status(503).json({
      status: 'unavailable',
      modelId: live[0].id,
      error: `Canlı video sağlayıcısı (${live[0].providers.filter((p) => p.status === 'live').map((p) => p.provider).join(', ')}) ücretli kredi gerektirebilir; ücretsiz çalışma doğrulanamadığı için otomatik çağrı yapılmadı.`,
    });
  } catch (err) {
    res.status(502).json({
      status: 'error',
      error: err instanceof Error ? err.message : 'Video sağlayıcı kontrolü başarısız.',
    });
  }
});

// --- Optional Google Colab GPU Worker Proxy & Notebook Download ---
const COLAB_DIR = path.resolve(process.cwd(), 'colab');

function resolveColabArtifact(filename: string): string | null {
  const safeName = path.basename(filename);
  const full = path.resolve(COLAB_DIR, safeName);
  if (!full.startsWith(COLAB_DIR + path.sep)) return null;
  return fs.existsSync(full) ? full : null;
}

app.get('/api/colab/notebook', (_req, res) => {
  const filePath = resolveColabArtifact('TG_AI_Colab_GPU.ipynb');
  if (!filePath) {
    res.status(404).json({ error: 'Colab defter dosyası bulunamadı.' });
    return;
  }
  res.setHeader('Content-Type', 'application/x-ipynb+json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="TG_AI_Colab_GPU.ipynb"');
  res.sendFile(filePath);
});

app.get('/api/colab/script', (_req, res) => {
  const filePath = resolveColabArtifact('tg_ai_colab_server.py');
  if (!filePath) {
    res.status(404).json({ error: 'Colab sunucu script dosyası bulunamadı.' });
    return;
  }
  res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="tg_ai_colab_server.py"');
  res.sendFile(filePath);
});

app.get('/api/colab/models', async (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const catRaw = typeof req.query.category === 'string' ? req.query.category : 'recommended';
    const allowedCats: ColabModelCategory[] = ['all', 'recommended', 'chat', 'coding', 'uncensored', 'small', 'medium'];
    const category: ColabModelCategory = allowedCats.includes(catRaw as ColabModelCategory)
      ? (catRaw as ColabModelCategory)
      : 'recommended';
    const vramTotalMb = Number(req.query.vramTotalMb || 14913);
    const hasBnb = req.query.hasBnb !== 'false';
    const limit = Number(req.query.limit || 40);
    const models = await discoverColabModels({
      search,
      category,
      vramTotalMb: Number.isFinite(vramTotalMb) && vramTotalMb > 0 ? vramTotalMb : 14913,
      hasBnb,
      limit: Number.isFinite(limit) ? limit : 40,
    });
    res.json({ models, totalReturned: models.length, vramBudgetMb: Math.round((vramTotalMb || 14913) * 0.88) });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Hugging Face Colab modelleri alınamadı.',
    });
  }
});

function formatColabUpstreamError(
  status: number,
  detail?: string,
  keySource?: 'request' | 'session' | 'env',
): string {
  if (status === 401 || status === 403) {
    if (keySource === 'env') {
      return "Colab sunucusundaki API anahtarı ile AI Studio'daki 'Colab_API_Key' eşleşmiyor. Colab sunucusunu aynı anahtarla (TG_AI_API_KEY) başlatın veya güncel anahtarı alana yapıştırın.";
    }
    return 'Colab API anahtarı geçersiz veya yetkisiz.';
  }
  if (status === 404) {
    return "Colab adresine ulaşıldı ancak TG AI /health uç noktası bulunamadı (HTTP 404). Colab'da TG AI FastAPI sunucu kodunun çalıştığından emin olun.";
  }
  if (status === 530) {
    return "Cloudflare tüneli kapalı veya süresi dolmuş (HTTP 530 / Error 1033). Colab'da sunucu hücresini yeniden çalıştırıp çıkan yeni URL bilgisini girin.";
  }
  return detail || `Colab sunucusu yanıt vermedi (HTTP ${status}).`;
}

async function parseJsonSafe(res: globalThis.Response): Promise<Record<string, unknown>> {
  const text = await res.text().catch(() => '');
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

app.get('/api/colab/session', async (req, res) => {
  const envKey = getEnvColabApiKey();
  const envKeyConfigured = Boolean(envKey);
  const saved = getSavedColabSession(req);
  const rawQueryUrl = typeof req.query.baseUrl === 'string' ? req.query.baseUrl.trim() : '';

  let targetBaseUrl = saved?.baseUrl || '';
  let targetApiKey = (saved?.apiKey || '').trim();
  let keySource: 'session' | 'env' = saved?.apiKey ? 'session' : 'env';

  if (!targetApiKey && envKey) {
    targetApiKey = envKey;
    keySource = 'env';
  }
  if (!targetBaseUrl && rawQueryUrl) {
    try {
      targetBaseUrl = validateColabBaseUrl(rawQueryUrl);
    } catch {
      res.json({ saved: false, connected: false, envKeyConfigured });
      return;
    }
  }

  if (!targetBaseUrl || !targetApiKey) {
    res.json({
      saved: Boolean(saved),
      connected: false,
      envKeyConfigured,
      ...(targetBaseUrl ? { baseUrl: targetBaseUrl } : {}),
    });
    return;
  }

  try {
    const upstream = await fetch(`${targetBaseUrl}/health`, {
      method: 'GET',
      headers: buildColabHeaders(targetApiKey),
      signal: AbortSignal.timeout(12_000),
      redirect: 'manual',
    });
    const data = await parseJsonSafe(upstream);
    if (!upstream.ok) {
      res.json({
        saved: true,
        connected: false,
        envKeyConfigured,
        baseUrl: targetBaseUrl,
        error: formatColabUpstreamError(
          upstream.status,
          typeof data.detail === 'string' ? data.detail : undefined,
          keySource,
        ),
      });
      return;
    }
    // Persist cookie session so subsequent requests work seamlessly without re-sending key
    saveColabSession(req, res, targetBaseUrl, targetApiKey);
    res.json({
      saved: true,
      connected: true,
      envKeyConfigured,
      baseUrl: targetBaseUrl,
      status: data,
    });
  } catch (err) {
    res.json({
      saved: true,
      connected: false,
      envKeyConfigured,
      baseUrl: targetBaseUrl,
      error: err instanceof Error ? err.message : 'Kayıtlı Colab sunucusuna şu anda ulaşılamıyor.',
    });
  }
});

app.post('/api/colab/disconnect', (req, res) => {
  clearColabSession(req, res);
  res.json({ ok: true, envKeyConfigured: isEnvColabKeyConfigured() });
});

app.post('/api/colab/health', async (req, res) => {
  const parsed = ColabConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçerli Colab URL ve API anahtarı girin.' });
    return;
  }
  try {
    const { baseUrl, apiKey, keySource } = resolveColabCredentials(req, parsed.data);
    const upstream = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: buildColabHeaders(apiKey),
      signal: AbortSignal.timeout(15_000),
      redirect: 'manual',
    });
    const data = await parseJsonSafe(upstream);
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: formatColabUpstreamError(
          upstream.status,
          typeof data.detail === 'string' ? data.detail : undefined,
          keySource,
        ),
      });
      return;
    }
    saveColabSession(req, res, baseUrl, apiKey);
    res.json({
      ...data,
      saved: true,
      baseUrl,
      envKeyConfigured: isEnvColabKeyConfigured(),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Colab sunucusuna bağlanılamadı.',
    });
  }
});

app.post('/api/colab/status', async (req, res) => {
  const parsed = ColabConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçerli Colab bağlantı bilgileri girin.' });
    return;
  }
  try {
    const { baseUrl, apiKey } = resolveColabCredentials(req, parsed.data);
    const upstream = await fetch(`${baseUrl}/api/status`, {
      method: 'GET',
      headers: buildColabHeaders(apiKey),
      signal: AbortSignal.timeout(12_000),
      redirect: 'manual',
    });
    const data = await parseJsonSafe(upstream);
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: formatColabUpstreamError(upstream.status, typeof data.detail === 'string' ? data.detail : undefined),
      });
      return;
    }
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Colab durumu alınamadı.' });
  }
});

app.post('/api/colab/load', async (req, res) => {
  const schema = ColabConnectionSchema.extend({
    modelId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/),
    quantization: z.enum(['auto', '4bit', '8bit', 'fp16', 'fp32']).default('auto'),
    trustRemoteCode: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Model kimliği veya Colab bağlantı bilgileri geçersiz.' });
    return;
  }
  try {
    const { baseUrl, apiKey } = resolveColabCredentials(req, parsed.data);
    const upstream = await fetch(`${baseUrl}/api/load`, {
      method: 'POST',
      headers: buildColabHeaders(apiKey),
      body: JSON.stringify({
        model_id: parsed.data.modelId,
        quantization: parsed.data.quantization,
        trust_remote_code: parsed.data.trustRemoteCode,
      }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'manual',
    });
    const data = await parseJsonSafe(upstream);
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: formatColabUpstreamError(upstream.status, typeof data.detail === 'string' ? data.detail : undefined),
      });
      return;
    }
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Colab model yükleme başlatılamadı.' });
  }
});

app.post('/api/colab/unload', async (req, res) => {
  const parsed = ColabConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçerli Colab bağlantı bilgileri girin.' });
    return;
  }
  try {
    const { baseUrl, apiKey } = resolveColabCredentials(req, parsed.data);
    const upstream = await fetch(`${baseUrl}/api/unload`, {
      method: 'POST',
      headers: buildColabHeaders(apiKey),
      signal: AbortSignal.timeout(15_000),
      redirect: 'manual',
    });
    const data = await parseJsonSafe(upstream);
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: formatColabUpstreamError(upstream.status, typeof data.detail === 'string' ? data.detail : undefined),
      });
      return;
    }
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Colab bellek boşaltılamadı.' });
  }
});

app.post('/api/colab/stop', async (req, res) => {
  const parsed = ColabConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçerli Colab bağlantı bilgileri girin.' });
    return;
  }
  try {
    const { baseUrl, apiKey } = resolveColabCredentials(req, parsed.data);
    const upstream = await fetch(`${baseUrl}/api/stop`, {
      method: 'POST',
      headers: buildColabHeaders(apiKey),
      signal: AbortSignal.timeout(10_000),
      redirect: 'manual',
    });
    const data = await parseJsonSafe(upstream);
    res.status(upstream.ok ? 200 : upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Durdurma sinyali gönderilemedi.' });
  }
});

app.post('/api/colab/chat', async (req, res) => {
  const schema = ColabConnectionSchema.extend({
    messages: z.array(
      z.object({
        role: z.enum(['system', 'user', 'assistant']),
        content: z.string().max(60000),
      }),
    ).min(1).max(100),
    systemPrompt: z.string().max(8000).optional(),
    temperature: z.number().min(0).max(2).default(0.7),
    topP: z.number().min(0.01).max(1).default(0.9),
    maxTokens: z.number().min(0).max(131072).nullable().optional(),
    repetitionPenalty: z.number().min(1).max(1.5).default(1.05),
    enableThinking: z.boolean().default(false),
    responseLanguage: z.enum(['tr', 'auto']).default('tr'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Geçersiz Colab sohbet isteği.' });
    return;
  }

  let creds: { baseUrl: string; apiKey: string };
  try {
    creds = resolveColabCredentials(req, parsed.data);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Geçersiz Colab URL veya oturum.' });
    return;
  }

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  try {
    const sendChat = (maxTokensPayload: number | null) =>
      fetch(`${creds.baseUrl}/api/chat`, {
        method: 'POST',
        headers: buildColabHeaders(creds.apiKey),
        body: JSON.stringify({
          messages: parsed.data.messages,
          system_prompt: parsed.data.systemPrompt,
          temperature: parsed.data.temperature,
          top_p: parsed.data.topP,
          max_tokens: maxTokensPayload,
          repetition_penalty: parsed.data.repetitionPenalty,
          enable_thinking: parsed.data.enableThinking,
          response_language: parsed.data.responseLanguage,
          stream: true,
        }),
        signal: abortController.signal,
        redirect: 'manual',
      });

    const requestedMaxTokens =
      parsed.data.maxTokens && parsed.data.maxTokens > 0
        ? Math.round(parsed.data.maxTokens)
        : null;

    let upstream = await sendChat(requestedMaxTokens);
    if (upstream.status === 422 && requestedMaxTokens === null) {
      // Older Colab server before Cell 2/3 update still requires int <= 4096
      upstream = await sendChat(4096);
    }

    if (!upstream.ok || !upstream.body) {
      const errBody = await upstream.text().catch(() => '');
      res.status(upstream.status || 502).json({
        error: errBody.slice(0, 300) || `Colab yanıt hatası (HTTP ${upstream.status}).`,
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) res.write(Buffer.from(value));
    }
    res.end();
  } catch (err) {
    if (!abortController.signal.aborted) {
      if (!res.headersSent) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Colab akış hatası.' });
      } else {
        res.write(`event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : 'Akış kesildi.' })}\n\n`);
        res.end();
      }
    }
  }
});

// --- Frontend Serving ---
async function start() {
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build bulunamadı.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    logStructured('info', 'server_started', { port: PORT, mode: IS_PROD ? 'production' : 'development' });
  });
}

start().catch((err) => {
  logStructured('error', 'server_start_failed', { error: String(err) });
  process.exit(1);
});
