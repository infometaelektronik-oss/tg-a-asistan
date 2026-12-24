import type {
  BrowserTask,
  EngineId,
  HFFileEntry,
  HFModelSummary,
  HFProviderEntry,
  ModelCompatibility,
  ModelDownloadPlan,
  ModelFilePlanItem,
  TaskCategory,
  UncensoredAssessment,
} from '../src/types/tgai.ts';
import { isValidRepoId } from './security.ts';

const HF_API_BASE = 'https://huggingface.co/api/models';

const cache = new Map<string, { expiresAt: number; data: unknown }>();
const CACHE_TTL_MS = 45_000;

function getHeaders(): Record<string, string> {
  return {
    Accept: 'application/json',
    'User-Agent': 'TG-AI-Studio/2.0',
  };
}

function detectFileFormat(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.onnx')) return 'ONNX';
  if (lower.endsWith('.gguf')) return 'GGUF';
  if (lower.endsWith('.safetensors')) return 'Safetensors';
  if (lower.endsWith('.bin')) return 'PyTorch BIN';
  if (lower.endsWith('.pt') || lower.endsWith('.pth')) return 'PyTorch PT';
  if (lower.endsWith('.ckpt')) return 'Checkpoint';
  if (lower.endsWith('.json')) return 'Config JSON';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'Metin';
  return 'Diğer';
}

function extractParamCountBillions(modelId: string, tags: string[], safetensorsTotal?: number): { label: string | null; billions: number | null } {
  if (safetensorsTotal && safetensorsTotal > 0) {
    const b = safetensorsTotal / 1e9;
    if (b >= 1) return { label: `${b.toFixed(b >= 10 ? 0 : 1)}B`, billions: b };
    return { label: `${Math.round(safetensorsTotal / 1e6)}M`, billions: b };
  }
  const hay = `${modelId} ${tags.join(' ')}`;
  const match = hay.match(/\b(\d{1,3}(?:\.\d+)?)\s*([BM])\b/i);
  if (!match) return { label: null, billions: null };
  const val = Number(match[1]);
  const unit = match[2].toUpperCase();
  if (!Number.isFinite(val) || val <= 0 || val > 2000) return { label: null, billions: null };
  if (unit === 'B') return { label: `${val}B`, billions: val };
  return { label: `${val}M`, billions: val / 1000 };
}

function extractLicense(tags: string[], cardData?: Record<string, unknown>): string {
  if (cardData && typeof cardData.license === 'string' && cardData.license.trim()) {
    return cardData.license.trim();
  }
  const licTag = tags.find((t) => t.startsWith('license:'));
  if (licTag) return licTag.replace('license:', '');
  return 'Belirtilmemiş';
}

function parseProviders(rawMapping: unknown): HFProviderEntry[] {
  if (!Array.isArray(rawMapping)) return [];
  const entries: HFProviderEntry[] = [];
  for (const item of rawMapping) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const provider = typeof obj.provider === 'string' ? obj.provider : '';
    const providerId = typeof obj.providerId === 'string' ? obj.providerId : '';
    const status = typeof obj.status === 'string' ? obj.status : 'unknown';
    const task = typeof obj.task === 'string' ? obj.task : '';
    const perf = obj.performance as { requestLatencyMs?: number } | undefined;
    const latencyMs = typeof perf?.requestLatencyMs === 'number' ? Math.round(perf.requestLatencyMs) : null;
    if (provider) {
      entries.push({ provider, providerId, status, task, latencyMs });
    }
  }
  return entries;
}

const BROWSER_SUPPORTED_TASKS = new Set<BrowserTask>([
  'text-generation',
  'summarization',
  'translation',
  'text-classification',
  'feature-extraction',
  'object-detection',
  'automatic-speech-recognition',
  'image-classification',
  'zero-shot-image-classification',
]);

function mapPipelineToBrowserTask(pipelineTag: string, tags: string[]): BrowserTask | null {
  const tag = pipelineTag.toLowerCase();
  if (tag === 'text-generation' || tag === 'conversational') return 'text-generation';
  if (tag === 'summarization') return 'summarization';
  if (tag === 'translation') return 'translation';
  if (tag === 'text-classification' || tag === 'sentiment-analysis') return 'text-classification';
  if (tag === 'feature-extraction' || tag === 'sentence-similarity') return 'feature-extraction';
  if (tag === 'object-detection') return 'object-detection';
  if (tag === 'automatic-speech-recognition') return 'automatic-speech-recognition';
  if (tag === 'image-classification') return 'image-classification';
  if (tag === 'zero-shot-image-classification') return 'zero-shot-image-classification';
  if (tags.includes('sentence-transformers') && !tag) return 'feature-extraction';
  return BROWSER_SUPPORTED_TASKS.has(tag as BrowserTask) ? (tag as BrowserTask) : null;
}

function assessUncensored(
  id: string,
  tags: string[],
  pipelineTag: string,
  readmeText?: string,
): UncensoredAssessment | undefined {
  const lowerId = id.toLowerCase();
  const lowerTags = tags.map((t) => t.toLowerCase());
  const lowerReadme = (readmeText || '').toLowerCase();

  const hasUncensoredTag = lowerTags.some((t) =>
    ['uncensored', 'decensored', 'abliterated', 'heretic', 'unfiltered'].includes(t),
  );
  const hasUncensoredName = /uncensored|decensored|abliterated|heretic|dolphin|wizardlm-uncensored|nous-hermes/i.test(lowerId);
  const hasRoleplay = lowerTags.some((t) => ['roleplay', 'rp', 'creative-writing', 'storytelling'].includes(t)) || /roleplay|creative|story/i.test(lowerId);
  const hasCodingTech = lowerTags.some((t) => ['code', 'coding', 'cybersecurity', 'coder'].includes(t)) || /coder|code|cyber/i.test(lowerId);
  const hasLessRestrictive = lowerTags.some((t) => ['less-restrictive', 'nsfw', 'unaligned'].includes(t));

  if (!hasUncensoredTag && !hasUncensoredName && !hasRoleplay && !hasLessRestrictive) {
    return undefined;
  }

  const cardConfirms =
    Boolean(readmeText) &&
    /(abliterat|uncensor|decensor|refusal|less restrict|orthogonal|heretic|roleplay|creative writing)/i.test(lowerReadme);

  if (hasUncensoredTag || hasUncensoredName) {
    return {
      claimed: true,
      verifiedFromCard: cardConfirms,
      subCategory: 'uncensored',
      categoryTr: 'Sansürsüz (Uncensored)',
      noteTr: cardConfirms
        ? 'Model kartında sansürsüz / abliterated eğitimi belirtilmiş. Gerçek ret eğilimi kullanım sırasında test edilmelidir.'
        : 'İsim veya etiket düzeyinde sansürsüz olarak işaretlenmiş; model kartı incelenmeden doğrulanmış sayılmaz.',
    };
  }
  if (hasLessRestrictive) {
    return {
      claimed: true,
      verifiedFromCard: cardConfirms,
      subCategory: 'less-restrictive',
      categoryTr: 'Az Kısıtlayıcı',
      noteTr: cardConfirms
        ? 'Model kartında daha az kısıtlayıcı ayarlama belirtilmiş.'
        : 'Etiket düzeyinde daha az kısıtlayıcı olarak listeleniyor.',
    };
  }
  if (hasRoleplay) {
    return {
      claimed: false,
      verifiedFromCard: cardConfirms,
      subCategory: 'roleplay',
      categoryTr: 'Rol Yapma & Yaratıcı Yazım',
      noteTr: 'Rol yapma ve yaratıcı yazım amaçlı etiketlenmiş model.',
    };
  }
  if (hasCodingTech && pipelineTag === 'text-generation') {
    return {
      claimed: false,
      verifiedFromCard: cardConfirms,
      subCategory: 'coding-tech',
      categoryTr: 'Gelişmiş Kodlama & Teknik',
      noteTr: 'Kodlama ve teknik görevler için etiketlenmiş model.',
    };
  }
  return undefined;
}

export function analyzeModelCompatibility(raw: {
  id: string;
  pipeline_tag?: string;
  tags?: string[];
  library_name?: string;
  safetensors?: { total?: number };
  config?: { architectures?: string[]; model_type?: string };
  siblings?: Array<{ rfilename?: string; size?: number }>;
  providers?: HFProviderEntry[];
  readmeExcerpt?: string;
}): ModelCompatibility {
  const tags = (raw.tags ?? []).map((t) => t.toLowerCase());
  const task = (raw.pipeline_tag || '').toLowerCase();
  const providers = raw.providers ?? [];
  const liveProviders = providers.filter((p) => p.status === 'live');
  const siblings = raw.siblings ?? [];

  const formatSet = new Set<string>();
  let weightBytes = 0;
  let hasOnnxFile = false;
  for (const s of siblings) {
    const fn = s.rfilename || '';
    const fmt = detectFileFormat(fn);
    if (fmt === 'ONNX') hasOnnxFile = true;
    if (['ONNX', 'GGUF', 'Safetensors', 'PyTorch BIN', 'PyTorch PT', 'Checkpoint'].includes(fmt)) {
      formatSet.add(fmt);
      if (typeof s.size === 'number' && s.size > 0) {
        weightBytes += s.size;
      }
    }
  }
  const hasOnnxTag = tags.includes('onnx') || raw.id.toLowerCase().includes('-onnx');
  const hasTransformersJsTag = tags.includes('transformers.js') || tags.includes('onnx-community') || raw.id.toLowerCase().startsWith('onnx-community/') || raw.id.toLowerCase().startsWith('xenova/');
  const hasOnnx = hasOnnxFile || hasOnnxTag || hasTransformersJsTag;

  if (hasOnnx) formatSet.add('ONNX');
  if (tags.includes('gguf') || raw.id.toLowerCase().includes('gguf')) formatSet.add('GGUF');
  if (tags.includes('safetensors') || raw.safetensors?.total) formatSet.add('Safetensors');
  const formats = Array.from(formatSet);

  const { label: paramLabel, billions } = extractParamCountBillions(
    raw.id,
    tags,
    raw.safetensors?.total,
  );

  const isQuantized =
    hasOnnx ||
    formats.includes('GGUF') ||
    tags.some((t) => ['awq', 'gptq', 'bnb', '4-bit', '8-bit', 'q4', 'q4f16', 'fp8', 'quantized'].includes(t)) ||
    /q[2-8]_[k01m]|q4|int4|int8|awq|gptq|gguf/i.test(raw.id);

  let estimatedRamGb: number | null = null;
  let estimatedVramGb: number | null = null;
  if (weightBytes > 0 && !hasOnnx) {
    const gb = weightBytes / (1024 ** 3);
    estimatedVramGb = Math.max(0.4, Number((gb * 1.15).toFixed(1)));
    estimatedRamGb = Math.max(0.6, Number((gb * 1.3).toFixed(1)));
  } else if (billions !== null) {
    const bytesPerParam = isQuantized ? 0.6 : 2.0;
    const rawGb = billions * bytesPerParam;
    estimatedVramGb = Math.max(0.3, Number((rawGb * 1.2).toFixed(1)));
    estimatedRamGb = Math.max(0.5, Number((rawGb * 1.35).toFixed(1)));
  }

  const browserTask = mapPipelineToBrowserTask(task, tags);
  const tooLargeForBrowser = billions !== null && billions > 4.5;
  const browserRunnable =
    Boolean(browserTask) &&
    hasOnnx &&
    !tooLargeForBrowser &&
    !tags.includes('diffusers');

  const recommendedDtype: ModelCompatibility['recommendedDtype'] =
    billions !== null && billions >= 0.8 ? 'q4' : hasTransformersJsTag ? 'q8' : 'fp32';

  let browserReasonTr = '';
  if (browserRunnable && browserTask) {
    browserReasonTr = `Tarayıcıda Transformers.js (${recommendedDtype.toUpperCase()}) ile WebGPU/WASM üzerinde ücretsiz ve çevrimdışı çalıştırılabilir.`;
  } else if (!hasOnnx) {
    browserReasonTr = 'Bu modelde ONNX / Transformers.js tarayıcı ağırlıkları bulunmuyor. Yalnızca katalogda incelenebilir.';
  } else if (tooLargeForBrowser) {
    browserReasonTr = `Model boyutu (~${paramLabel}) tarayıcı belleği sınırını aşabilir. Daha küçük kuantize bir ONNX sürümü tercih edin.`;
  } else if (!browserTask) {
    browserReasonTr = `"${task || 'belirtilmemiş'}" görevi şu anda tarayıcı çalışma zamanında doğrudan desteklenmiyor.`;
  } else {
    browserReasonTr = 'Tarayıcı uyumluluğu doğrulanamadı.';
  }

  const supportedTasks = new Set<string>();
  if (task) supportedTasks.add(task);
  if (browserTask) supportedTasks.add(browserTask);
  if (tags.includes('conversational') || tags.includes('chat')) supportedTasks.add('chat');
  if (tags.includes('code') || raw.id.toLowerCase().includes('coder')) supportedTasks.add('coding');
  if (tags.includes('reasoning') || /r1|think|reason/i.test(raw.id)) supportedTasks.add('reasoning');
  if (tags.includes('math') || /math/i.test(raw.id)) supportedTasks.add('math');
  if (task === 'text-classification' || task === 'zero-shot-classification') supportedTasks.add('classification');
  if (task === 'feature-extraction' || task === 'sentence-similarity') supportedTasks.add('embedding');
  if (task === 'object-detection') supportedTasks.add('object-detection');
  if (task === 'automatic-speech-recognition') supportedTasks.add('speech-recognition');
  if (task === 'text-to-speech' || task === 'text-to-audio') supportedTasks.add('text-to-speech');
  if (task === 'text-to-image') supportedTasks.add('image-generation');
  if (task === 'image-text-to-text' || task === 'visual-question-answering') supportedTasks.add('image-understanding');

  const engineSet = new Set<EngineId>();
  if (browserRunnable) engineSet.add('transformers-js');
  const architecture = raw.config?.architectures?.[0] || raw.config?.model_type || raw.library_name || null;

  let level: ModelCompatibility['level'] = 'catalog_only';
  let labelTr = 'Tarayıcıda Desteklenmiyor';
  let requiresGpu = false;
  let reasonTr = browserReasonTr;

  if (browserRunnable) {
    level = 'browser_runnable';
    labelTr = 'Tarayıcıda Çalıştırılabilir';
    reasonTr = browserReasonTr;
  } else if (formats.includes('GGUF')) {
    level = 'cpu_compatible';
    labelTr = 'Yalnızca GGUF (Katalog)';
    reasonTr = 'Bu depo GGUF formatındadır; tarayıcı içi çıkarım için ONNX / Transformers.js sürümlerini seçin.';
  } else if (estimatedVramGb !== null && estimatedVramGb > 6) {
    level = 'gpu_required';
    labelTr = 'Tarayıcı Belleğini Aşar';
    requiresGpu = true;
    reasonTr = browserReasonTr;
  }

  const uncensoredAssessment = assessUncensored(raw.id, tags, task, raw.readmeExcerpt);

  return {
    level,
    labelTr,
    estimatedRamGb,
    estimatedVramGb,
    formats,
    parameterCountLabel: paramLabel,
    architecture,
    supportedTasks: Array.from(supportedTasks),
    compatibleEngines: Array.from(engineSet),
    recommendedEngine: browserRunnable ? 'transformers-js' : null,
    requiresGpu,
    hasLiveProvider: liveProviders.length > 0,
    browserRunnable,
    browserTask,
    browserReasonTr,
    hasOnnx,
    hasTransformersJsTag,
    recommendedDtype,
    uncensoredAssessment,
    reasonTr,
  };
}

function buildCategoryQuery(category: TaskCategory): { pipelineTag?: string; filter?: string; searchBoost?: string } {
  switch (category) {
    case 'browser-ready':
      return { filter: 'transformers.js' };
    case 'chat':
      return { pipelineTag: 'text-generation' };
    case 'coding':
      return { pipelineTag: 'text-generation', searchBoost: 'code' };
    case 'reasoning':
      return { pipelineTag: 'text-generation', searchBoost: 'reasoning' };
    case 'math':
      return { pipelineTag: 'text-generation', searchBoost: 'math' };
    case 'summarization':
      return { pipelineTag: 'summarization' };
    case 'translation':
      return { pipelineTag: 'translation' };
    case 'classification':
      return { pipelineTag: 'text-classification' };
    case 'embedding':
      return { pipelineTag: 'feature-extraction' };
    case 'image-generation':
      return { pipelineTag: 'text-to-image' };
    case 'image-understanding':
      return { pipelineTag: 'image-text-to-text' };
    case 'object-detection':
      return { pipelineTag: 'object-detection' };
    case 'speech-recognition':
      return { pipelineTag: 'automatic-speech-recognition' };
    case 'text-to-speech':
      return { pipelineTag: 'text-to-speech' };
    case 'audio-processing':
      return { pipelineTag: 'audio-classification' };
    case 'video-processing':
      return { pipelineTag: 'video-classification' };
    case 'document-analysis':
      return { pipelineTag: 'document-question-answering' };
    case 'ocr':
      return { searchBoost: 'ocr' };
    case 'multimodal':
      return { pipelineTag: 'image-text-to-text' };
    case 'uncensored':
      return { pipelineTag: 'text-generation', searchBoost: 'uncensored' };
    case 'less-restrictive':
      return { pipelineTag: 'text-generation', searchBoost: 'abliterated' };
    case 'roleplay':
      return { pipelineTag: 'text-generation', searchBoost: 'roleplay' };
    case 'instruct':
      return { pipelineTag: 'text-generation', searchBoost: 'instruct' };
    default:
      return {};
  }
}

function mapRawModel(item: Record<string, unknown>): HFModelSummary {
  const id = String(item.id || item.modelId || '');
  const parts = id.split('/');
  const author = parts.length > 1 ? parts[0] : String(item.author || 'topluluk');
  const name = parts.length > 1 ? parts.slice(1).join('/') : id;
  const tags = Array.isArray(item.tags) ? (item.tags as string[]) : [];
  const cardData = (item.cardData as Record<string, unknown> | undefined) ?? undefined;
  const providers = parseProviders(item.inferenceProviderMapping);

  const compatibility = analyzeModelCompatibility({
    id,
    pipeline_tag: typeof item.pipeline_tag === 'string' ? item.pipeline_tag : undefined,
    tags,
    library_name: typeof item.library_name === 'string' ? item.library_name : undefined,
    safetensors: item.safetensors as { total?: number } | undefined,
    config: item.config as { architectures?: string[]; model_type?: string } | undefined,
    siblings: item.siblings as Array<{ rfilename?: string; size?: number }> | undefined,
    providers,
  });

  return {
    id,
    author,
    name,
    description:
      (cardData && typeof cardData.summary === 'string' && cardData.summary) ||
      `${compatibility.architecture || 'Açık kaynak'} · ${typeof item.pipeline_tag === 'string' ? item.pipeline_tag : 'Çok amaçlı model'}`,
    pipelineTag: typeof item.pipeline_tag === 'string' ? item.pipeline_tag : 'belirtilmemiş',
    tags: tags.slice(0, 14),
    downloads: typeof item.downloads === 'number' ? item.downloads : 0,
    likes: typeof item.likes === 'number' ? item.likes : 0,
    lastModified: typeof item.lastModified === 'string' ? item.lastModified : '',
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
    license: extractLicense(tags, cardData),
    gated: Boolean(item.gated),
    private: Boolean(item.private),
    repoUrl: `https://huggingface.co/${id}`,
    libraryName: typeof item.library_name === 'string' ? item.library_name : '',
    providers,
    compatibility,
  };
}

export async function searchHuggingFaceModels(params: {
  search?: string;
  category?: TaskCategory;
  format?: string;
  license?: string;
  browserOnly?: boolean;
  hostedOnly?: boolean;
  sort?: 'downloads' | 'likes' | 'lastModified' | 'trendingScore' | 'createdAt';
  limit?: number;
  offset?: number;
}): Promise<{ models: HFModelSummary[]; totalReturned: number; hasMore: boolean; source: string }> {
  const limit = Math.min(Math.max(Number(params.limit || 20), 1), 40);
  const offset = Math.max(Number(params.offset || 0), 0);
  const fetchLimit = Math.min(limit + offset + 1, 100);

  const catQuery = buildCategoryQuery(params.category || 'all');
  const qs = new URLSearchParams();
  const combinedSearch = [params.search?.trim(), catQuery.searchBoost].filter(Boolean).join(' ');
  if (combinedSearch) qs.set('search', combinedSearch);
  if (catQuery.pipelineTag) qs.set('pipeline_tag', catQuery.pipelineTag);

  const filters: string[] = [];
  if (catQuery.filter) filters.push(catQuery.filter);
  if (params.browserOnly && !filters.includes('transformers.js')) filters.push('transformers.js');
  if (params.format && params.format !== 'all' && !filters.includes(params.format.toLowerCase())) {
    filters.push(params.format.toLowerCase());
  }
  if (params.license && params.license !== 'all') filters.push(`license:${params.license}`);
  for (const f of filters) {
    qs.append('filter', f);
  }

  const sort = params.sort || 'downloads';
  qs.set('sort', sort);
  qs.set('direction', '-1');
  qs.set('limit', String(fetchLimit));
  // Note: Hugging Face Hub returns `id` automatically; expand=id returns HTTP 400
  for (const field of [
    'author', 'pipeline_tag', 'tags', 'downloads', 'likes',
    'lastModified', 'createdAt', 'library_name', 'gated', 'private',
    'cardData', 'safetensors', 'config', 'inferenceProviderMapping',
  ]) {
    qs.append('expand', field);
  }

  const url = `${HF_API_BASE}?${qs.toString()}`;
  const cacheKey = `search:${url}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    const cached = hit.data as HFModelSummary[];
    const page = cached.slice(offset, offset + limit);
    return { models: page, totalReturned: page.length, hasMore: cached.length > offset + limit, source: 'huggingface-hub-live-cache' };
  }

  const response = await fetch(url, {
    headers: getHeaders(),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw new Error(`Hugging Face katalog erişim hatası (${response.status}).`);
  }
  const rawList = (await response.json()) as Array<Record<string, unknown>>;
  const mapped = rawList.map(mapRawModel);

  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: mapped });
  const page = mapped.slice(offset, offset + limit);
  return {
    models: page,
    totalReturned: page.length,
    hasMore: mapped.length > offset + limit,
    source: 'huggingface-hub-live',
  };
}

export async function discoverBrowserModels(params: {
  task?: string;
  limit?: number;
  search?: string;
}): Promise<HFModelSummary[]> {
  const limit = Math.min(Math.max(Number(params.limit || 24), 1), 50);
  const qs = new URLSearchParams();
  qs.append('filter', 'transformers.js');
  if (params.task && params.task !== 'all') {
    qs.set('pipeline_tag', params.task);
  }
  if (params.search?.trim()) {
    qs.set('search', params.search.trim());
  }
  qs.set('sort', 'downloads');
  qs.set('direction', '-1');
  qs.set('limit', String(limit));
  for (const field of [
    'author', 'pipeline_tag', 'tags', 'downloads', 'likes',
    'lastModified', 'library_name', 'gated', 'private', 'cardData',
    'safetensors', 'config',
  ]) {
    qs.append('expand', field);
  }

  const url = `${HF_API_BASE}?${qs.toString()}`;
  const cacheKey = `browser:${url}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data as HFModelSummary[];
  }

  const res = await fetch(url, {
    headers: getHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Tarayıcı modeli keşfi başarısız (${res.status}).`);
  }
  const list = ((await res.json()) as Array<Record<string, unknown>>)
    .map(mapRawModel)
    .filter((m) => m.compatibility.browserRunnable && !m.gated);
  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: list });
  return list;
}

export async function discoverHostedModels(params: {
  task?: string;
  limit?: number;
  search?: string;
}): Promise<HFModelSummary[]> {
  // Redirect default discovery to browser-runnable ONNX models so nothing ever forces HF_TOKEN
  return discoverBrowserModels(params);
}

export async function getHuggingFaceModelDetail(repoId: string): Promise<HFModelSummary & { readmeExcerpt?: string }> {
  if (!isValidRepoId(repoId)) {
    throw new Error('Geçersiz Hugging Face model kimliği.');
  }

  const cacheKey = `detail:${repoId}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data as HFModelSummary & { readmeExcerpt?: string };
  }

  const encoded = repoId.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(
    `${HF_API_BASE}/${encoded}?blobs=true&expand=pipeline_tag&expand=tags&expand=downloads&expand=likes&expand=lastModified&expand=createdAt&expand=library_name&expand=gated&expand=private&expand=cardData&expand=safetensors&expand=config&expand=siblings&expand=inferenceProviderMapping`,
    { headers: getHeaders(), signal: AbortSignal.timeout(12_000) },
  );
  if (!res.ok) {
    throw new Error(`Model ayrıntısı alınamadı (${res.status}): ${repoId}`);
  }
  const item = (await res.json()) as Record<string, unknown>;
  const tags = Array.isArray(item.tags) ? (item.tags as string[]) : [];
  const cardData = (item.cardData as Record<string, unknown> | undefined) ?? undefined;
  const providers = parseProviders(item.inferenceProviderMapping);
  const rawSiblings = Array.isArray(item.siblings)
    ? (item.siblings as Array<{ rfilename?: string; size?: number }>)
    : [];

  let readmeExcerpt: string | undefined;
  try {
    const readmeRes = await fetch(`https://huggingface.co/${encoded}/raw/main/README.md`, {
      headers: getHeaders(),
      signal: AbortSignal.timeout(4_500),
    });
    if (readmeRes.ok) {
      const text = await readmeRes.text();
      readmeExcerpt = text.replace(/^---[\s\S]*?---/, '').trim().slice(0, 1600);
    }
  } catch {
    readmeExcerpt = undefined;
  }

  const files: HFFileEntry[] = rawSiblings
    .filter((s) => typeof s.rfilename === 'string')
    .map((s) => ({
      rfilename: s.rfilename!,
      size: typeof s.size === 'number' ? s.size : 0,
      format: detectFileFormat(s.rfilename!),
    }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 60);

  const totalSizeBytes = files.reduce((sum, f) => sum + f.size, 0);
  const compatibility = analyzeModelCompatibility({
    id: repoId,
    pipeline_tag: typeof item.pipeline_tag === 'string' ? item.pipeline_tag : undefined,
    tags,
    library_name: typeof item.library_name === 'string' ? item.library_name : undefined,
    safetensors: item.safetensors as { total?: number } | undefined,
    config: item.config as { architectures?: string[]; model_type?: string } | undefined,
    siblings: rawSiblings,
    providers,
    readmeExcerpt,
  });

  const parts = repoId.split('/');
  const detail: HFModelSummary & { readmeExcerpt?: string } = {
    id: repoId,
    author: parts.length > 1 ? parts[0] : 'topluluk',
    name: parts.length > 1 ? parts.slice(1).join('/') : repoId,
    description:
      (cardData && typeof cardData.summary === 'string' && cardData.summary) ||
      readmeExcerpt?.split('\n').find((l) => l.trim().length > 20)?.slice(0, 220) ||
      `${compatibility.architecture || 'Açık kaynak'} · ${typeof item.pipeline_tag === 'string' ? item.pipeline_tag : 'Çok amaçlı model'}`,
    pipelineTag: typeof item.pipeline_tag === 'string' ? item.pipeline_tag : 'belirtilmemiş',
    tags: tags.slice(0, 16),
    downloads: typeof item.downloads === 'number' ? item.downloads : 0,
    likes: typeof item.likes === 'number' ? item.likes : 0,
    lastModified: typeof item.lastModified === 'string' ? item.lastModified : '',
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
    license: extractLicense(tags, cardData),
    gated: Boolean(item.gated),
    private: Boolean(item.private),
    repoUrl: `https://huggingface.co/${repoId}`,
    libraryName: typeof item.library_name === 'string' ? item.library_name : '',
    providers,
    compatibility,
    files,
    totalSizeBytes,
    readmeExcerpt,
  };

  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: detail });
  return detail;
}

export function buildDownloadUrl(repoId: string, filename: string): string {
  const encodedRepo = repoId.split('/').map(encodeURIComponent).join('/');
  const encodedFile = filename.split('/').map(encodeURIComponent).join('/');
  return `https://huggingface.co/${encodedRepo}/resolve/main/${encodedFile}?download=true`;
}

interface TreeEntry {
  type?: string;
  path?: string;
  size?: number;
  lfs?: { size?: number };
}

function getEntrySize(e: TreeEntry): number {
  if (typeof e.lfs?.size === 'number' && e.lfs.size > 0) return e.lfs.size;
  return typeof e.size === 'number' && e.size > 0 ? e.size : 0;
}

function classifyDtypeFromFilename(name: string): 'q4f16' | 'q4' | 'q8' | 'int8' | 'uint8' | 'bnb4' | 'fp16' | 'fp32' {
  const lower = name.toLowerCase();
  if (lower.includes('_q4f16.onnx')) return 'q4f16';
  if (lower.includes('_bnb4.onnx')) return 'bnb4';
  if (lower.includes('_q4.onnx')) return 'q4';
  if (lower.includes('_quantized.onnx')) return 'q8';
  if (lower.includes('_int8.onnx')) return 'int8';
  if (lower.includes('_uint8.onnx')) return 'uint8';
  if (lower.includes('_fp16.onnx')) return 'fp16';
  return 'fp32';
}

function isEssentialSupportFile(filePath: string): 'config' | 'tokenizer' | null {
  const base = filePath.split('/').pop()?.toLowerCase() || '';
  if (
    base === 'config.json' ||
    base === 'generation_config.json' ||
    base === 'preprocessor_config.json' ||
    base === 'feature_extractor_config.json' ||
    base === 'chat_template.json' ||
    base === 'quantize_config.json'
  ) {
    // Only root-level config files (avoid subfolder copies)
    if (!filePath.includes('/')) return 'config';
  }
  if (
    base === 'tokenizer.json' ||
    base === 'tokenizer_config.json' ||
    base === 'special_tokens_map.json' ||
    base === 'added_tokens.json' ||
    base === 'vocab.json' ||
    base === 'vocab.txt' ||
    base === 'merges.txt' ||
    base === 'sentencepiece.bpe.model'
  ) {
    if (!filePath.includes('/')) return 'tokenizer';
  }
  return null;
}

export async function getModelDownloadPlan(params: {
  repoId: string;
  preferredDtype?: string;
  device?: 'webgpu' | 'wasm' | 'auto';
}): Promise<ModelDownloadPlan> {
  const { repoId, preferredDtype, device = 'auto' } = params;
  if (!isValidRepoId(repoId)) {
    throw new Error('Geçersiz Hugging Face model kimliği.');
  }

  const cacheKey = `plan:${repoId}:${preferredDtype || 'auto'}:${device}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data as ModelDownloadPlan;
  }

  const encoded = repoId.split('/').map(encodeURIComponent).join('/');
  const [metaRes, treeRes] = await Promise.all([
    fetch(
      `${HF_API_BASE}/${encoded}?expand=pipeline_tag&expand=tags&expand=library_name&expand=gated&expand=private&expand=config`,
      { headers: getHeaders(), signal: AbortSignal.timeout(10_000) },
    ),
    fetch(
      `${HF_API_BASE}/${encoded}/tree/main?recursive=true`,
      { headers: getHeaders(), signal: AbortSignal.timeout(12_000) },
    ),
  ]);

  if (!metaRes.ok) {
    throw new Error(`Model bilgisi alınamadı (${metaRes.status}): ${repoId}`);
  }
  const meta = (await metaRes.json()) as Record<string, unknown>;
  const tags = Array.isArray(meta.tags) ? (meta.tags as string[]) : [];
  const gated = Boolean(meta.gated);
  const pipelineTag = typeof meta.pipeline_tag === 'string' ? meta.pipeline_tag : 'belirtilmemiş';

  const tree: TreeEntry[] = treeRes.ok ? ((await treeRes.json()) as TreeEntry[]) : [];
  const filesOnly = Array.isArray(tree) ? tree.filter((e) => e.type === 'file' && typeof e.path === 'string') : [];

  const siblings = filesOnly.map((e) => ({ rfilename: e.path!, size: getEntrySize(e) }));
  const compatibility = analyzeModelCompatibility({
    id: repoId,
    pipeline_tag: pipelineTag !== 'belirtilmemiş' ? pipelineTag : undefined,
    tags,
    library_name: typeof meta.library_name === 'string' ? meta.library_name : undefined,
    config: meta.config as { architectures?: string[]; model_type?: string } | undefined,
    siblings,
    providers: [],
  });

  // Collect ONNX graph files & external data shards
  const onnxGraphs = filesOnly.filter((e) => e.path!.toLowerCase().endsWith('.onnx'));
  const externalShards = filesOnly.filter((e) => /\.onnx_data/i.test(e.path!));

  // Group ONNX graphs by dtype variant
  const variantMap = new Map<string, { graphs: TreeEntry[]; shards: TreeEntry[] }>();
  for (const g of onnxGraphs) {
    const p = g.path!;
    const dt = classifyDtypeFromFilename(p);
    const group = variantMap.get(dt) || { graphs: [], shards: [] };
    group.graphs.push(g);
    // Attach companion external data shards (e.g. onnx/model_q4.onnx -> onnx/model_q4.onnx_data*)
    for (const s of externalShards) {
      if (s.path!.startsWith(p + '_data')) {
        group.shards.push(s);
      }
    }
    variantMap.set(dt, group);
  }

  // For encoder-decoder models (like Whisper), prefer encoder + decoder_model_merged over duplicate decoder files
  const availableDtypes: Array<{ dtype: string; weightBytes: number; files: string[] }> = [];
  const selectedFilesByDtype = new Map<string, TreeEntry[]>();

  for (const [dt, group] of variantMap.entries()) {
    let graphs = group.graphs;
    const hasMerged = graphs.some((g) => g.path!.includes('decoder_model_merged'));
    if (hasMerged) {
      graphs = graphs.filter((g) => {
        const p = g.path!;
        if (p.includes('decoder_model_merged')) return true;
        if (p.includes('decoder_model') || p.includes('decoder_with_past_model')) return false;
        return true;
      });
    }
    // Deduplicate shards matching selected graphs
    const shardSet = new Map<string, TreeEntry>();
    for (const g of graphs) {
      for (const s of externalShards) {
        if (s.path!.startsWith(g.path! + '_data')) {
          shardSet.set(s.path!, s);
        }
      }
    }
    const combined = [...graphs, ...shardSet.values()];
    const weightBytes = combined.reduce((sum, f) => sum + getEntrySize(f), 0);
    // Skip corrupt/placeholder ONNX files (e.g., 2-byte stub files on HF Hub)
    if (weightBytes < 1024) continue;
    availableDtypes.push({
      dtype: dt,
      weightBytes,
      files: combined.map((f) => f.path!),
    });
    selectedFilesByDtype.set(dt, combined);
  }

  // Pick safest/smallest compatible dtype (NEVER auto-pick fp32 if quantized exists!)
  const preferenceOrder: string[] =
    device === 'webgpu'
      ? ['q4f16', 'q4', 'q8', 'int8', 'uint8', 'bnb4', 'fp16', 'fp32']
      : ['q8', 'int8', 'uint8', 'q4', 'q4f16', 'bnb4', 'fp16', 'fp32'];

  let chosenDtype = preferredDtype && selectedFilesByDtype.has(preferredDtype) ? preferredDtype : '';
  if (!chosenDtype) {
    // Also map generic q8 alias cleanly
    if (preferredDtype === 'q8' && selectedFilesByDtype.has('int8')) chosenDtype = 'int8';
    else if (preferredDtype === 'q8' && selectedFilesByDtype.has('uint8')) chosenDtype = 'uint8';
  }
  if (!chosenDtype) {
    for (const cand of preferenceOrder) {
      if (selectedFilesByDtype.has(cand)) {
        chosenDtype = cand;
        break;
      }
    }
  }
  if (!chosenDtype && availableDtypes.length > 0) {
    availableDtypes.sort((a, b) => a.weightBytes - b.weightBytes);
    chosenDtype = availableDtypes[0].dtype;
  }

  const planFiles: ModelFilePlanItem[] = [];
  const addedPaths = new Set<string>();

  // Essential root config & tokenizer files first
  for (const e of filesOnly) {
    const kind = isEssentialSupportFile(e.path!);
    if (!kind) continue;
    const size = getEntrySize(e);
    if (addedPaths.has(e.path!)) continue;
    addedPaths.add(e.path!);
    planFiles.push({
      path: e.path!,
      size,
      url: `https://huggingface.co/${encoded}/resolve/main/${e.path!.split('/').map(encodeURIComponent).join('/')}`,
      kind,
      large: size > 5 * 1024 * 1024,
    });
  }

  // Selected ONNX weight files + companion external data shards
  const chosenWeights = chosenDtype ? selectedFilesByDtype.get(chosenDtype) || [] : [];
  let hasExternalData = false;
  for (const e of chosenWeights) {
    const p = e.path!;
    if (addedPaths.has(p)) continue;
    addedPaths.add(p);
    const size = getEntrySize(e);
    const isExt = /\.onnx_data/i.test(p);
    if (isExt) hasExternalData = true;
    planFiles.push({
      path: p,
      size,
      url: `https://huggingface.co/${encoded}/resolve/main/${p.split('/').map(encodeURIComponent).join('/')}`,
      kind: isExt ? 'external_data' : 'weights',
      large: size > 5 * 1024 * 1024,
    });
  }

  const totalBytes = planFiles.reduce((sum, f) => sum + f.size, 0);
  const largestFileBytes = planFiles.reduce((max, f) => Math.max(max, f.size), 0);
  const totalMb = totalBytes / (1024 * 1024);
  // Peak RAM estimate: weights buffer + ONNX Runtime compiled graph/KV-cache overhead
  const overhead = device === 'webgpu' ? 1.65 : 2.15;
  const estimatedPeakRamMb = Math.round(totalMb * overhead + (compatibility.browserTask === 'text-generation' ? 160 : 60));

  const sizeTier: ModelDownloadPlan['sizeTier'] =
    totalMb < 150 ? 'small' : totalMb < 600 ? 'medium' : totalMb < 1400 ? 'large' : 'very_large';

  let compatible = compatibility.browserRunnable && chosenWeights.length > 0 && !gated;
  let incompatibilityReasonTr: string | null = null;

  if (gated) {
    compatible = false;
    incompatibilityReasonTr = 'Bu model kısıtlı (gated) erişime sahip; token olmadan indirilemez.';
  } else if (chosenWeights.length === 0) {
    compatible = false;
    incompatibilityReasonTr = 'Bu depoda Transformers.js ile uyumlu ONNX ağırlık dosyası bulunamadı.';
  } else if (!compatibility.browserRunnable) {
    compatible = false;
    incompatibilityReasonTr = compatibility.browserReasonTr;
  }

  let warningTr: string | null = null;
  if (sizeTier === 'very_large') {
    warningTr = `Çok büyük model (~${Math.round(totalMb)} MB indirme, ~${estimatedPeakRamMb} MB tahmini bellek). Tarayıcıda çökme riski yüksektir.`;
  } else if (sizeTier === 'large') {
    warningTr = `Büyük model (~${Math.round(totalMb)} MB indirme). İndirme ve yükleme ayrı aşamalarda yapılır; masaüstü cihaz ve yüksek RAM önerilir.`;
  } else if (hasExternalData) {
    warningTr = 'Bu model harici ağırlık parçaları (.onnx_data) içeriyor; parçalar sıralı ve akışlı olarak indirilir.';
  }

  const normalizedDtype = (['q4f16', 'q4', 'q8', 'fp16', 'fp32', 'int8', 'uint8', 'bnb4'].includes(chosenDtype)
    ? chosenDtype
    : 'q4') as ModelDownloadPlan['selectedDtype'];

  const plan: ModelDownloadPlan = {
    modelId: repoId,
    task: compatibility.browserTask,
    pipelineTag,
    architecture: compatibility.architecture,
    selectedDtype: normalizedDtype,
    availableDtypes: availableDtypes.sort((a, b) => a.weightBytes - b.weightBytes),
    files: planFiles,
    totalBytes,
    largestFileBytes,
    estimatedPeakRamMb,
    hasExternalData,
    gated,
    compatible,
    incompatibilityReasonTr,
    warningTr,
    sizeTier,
  };

  cache.set(cacheKey, { expiresAt: Date.now() + 60_000, data: plan });
  return plan;
}

