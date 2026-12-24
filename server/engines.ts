import { GoogleGenAI } from '@google/genai';
import type { EngineId, EngineInfo, RouteDecision } from '../src/types/tgai.ts';
import { discoverHostedModels, getHuggingFaceModelDetail } from './huggingface.ts';

export interface EngineRuntimeConfig {
  allowPaidApis: boolean;
  allowGeminiFallback: boolean;
  allowHfRouter: boolean;
}

const PAID_GEMINI_MODEL_PREFIXES = [
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3-pro-image',
  'gemini-nano-banana-3',
  'gemini-3.1-flash-lite-image',
  'gemini-omni-1.2-flash',
  'genie-4',
  'lyria-4',
  'lyria-3.5',
  'lyria-3-clip-preview',
];

function isPaidGeminiModel(modelId: string): boolean {
  const clean = modelId.replace(/^models\//, '').toLowerCase();
  return PAID_GEMINI_MODEL_PREFIXES.some((p) => clean.startsWith(p));
}

function getGeminiClient(): GoogleGenAI | null {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function getHfToken(): string {
  return (process.env.HF_TOKEN || '').trim();
}

export async function probeAllEngines(config: EngineRuntimeConfig): Promise<EngineInfo[]> {
  const now = new Date().toISOString();
  const hfToken = getHfToken();
  const engines: EngineInfo[] = [];

  // Probe live HF Hub account if HF_TOKEN exists
  let hfAccountLabel: string | null = null;
  let hfTokenValid = false;
  let hfAuthError: string | null = null;
  let hfIsPro = false;

  if (hfToken) {
    try {
      const whoRes = await fetch('https://huggingface.co/api/whoami-v2', {
        headers: { Authorization: `Bearer ${hfToken}` },
        signal: AbortSignal.timeout(5000),
      });
      if (whoRes.ok) {
        const who = (await whoRes.json()) as { name?: string; isPro?: boolean; auth?: { accessToken?: { role?: string } } };
        hfTokenValid = true;
        hfIsPro = Boolean(who.isPro);
        hfAccountLabel = who.name ? `${who.name}${who.isPro ? ' (PRO)' : ' (Ücretsiz Hesap)'}` : 'Doğrulandı';
      } else {
        hfAuthError = `HF_TOKEN doğrulanamadı (HTTP ${whoRes.status}).`;
      }
    } catch (err) {
      hfAuthError = err instanceof Error ? err.message : 'Hugging Face kimlik kontrolü zaman aşımına uğradı.';
    }
  }

  // Fetch sample live hosted models from Hugging Face Hub directly
  let liveInferenceModels: string[] = [];
  let liveRouterModels: string[] = [];
  try {
    const [chatHosted, classifyHosted] = await Promise.all([
      discoverHostedModels({ task: 'text-generation', limit: 20 }),
      discoverHostedModels({ task: 'text-classification', limit: 8 }),
    ]);
    liveRouterModels = chatHosted
      .filter((m) => m.providers.some((p) => p.status === 'live' && p.provider !== 'hf-inference'))
      .map((m) => m.id);
    liveInferenceModels = [...chatHosted, ...classifyHosted]
      .filter((m) => m.providers.some((p) => p.status === 'live' && p.provider === 'hf-inference'))
      .map((m) => m.id);
  } catch {
    // Hub temporarily unreachable
  }

  // 1. Hugging Face Native Serverless Inference (hf-inference)
  if (!hfToken) {
    engines.push({
      id: 'hf-inference',
      name: 'Hugging Face Inference (hf-inference)',
      description: 'Hugging Face tarafından barındırılan sınıflandırma, özetleme, embedding ve ses modelleri.',
      kind: 'huggingface_hosted',
      isPaidPotential: false,
      requiresApproval: false,
      approved: true,
      configured: false,
      endpointUrl: 'https://router.huggingface.co/hf-inference',
      status: 'unconfigured',
      statusLabelTr: 'HF_TOKEN Bekleniyor',
      hardware: 'none',
      supportedTasks: ['classification', 'data-analysis', 'embedding', 'speech-to-text', 'text-to-speech', 'image-generation'],
      availableModels: liveInferenceModels.slice(0, 15),
      accountLabel: null,
      quotaNote: 'Katalog canlı ve ücretsiz taranabilir. Çıkarım istekleri için sunucu ortamında HF_TOKEN gereklidir.',
      errorMessage: null,
      checkedAt: now,
    });
  } else if (!hfTokenValid) {
    engines.push({
      id: 'hf-inference',
      name: 'Hugging Face Inference (hf-inference)',
      description: 'Hugging Face tarafından barındırılan sınıflandırma, özetleme, embedding ve ses modelleri.',
      kind: 'huggingface_hosted',
      isPaidPotential: false,
      requiresApproval: false,
      approved: true,
      configured: true,
      endpointUrl: 'https://router.huggingface.co/hf-inference',
      status: 'error',
      statusLabelTr: 'Erişim Hatası',
      hardware: 'none',
      supportedTasks: ['classification', 'data-analysis', 'embedding', 'speech-to-text', 'text-to-speech', 'image-generation'],
      availableModels: liveInferenceModels.slice(0, 15),
      accountLabel: null,
      quotaNote: hfAuthError || 'Geçersiz belirteç.',
      errorMessage: hfAuthError,
      checkedAt: now,
    });
  } else {
    engines.push({
      id: 'hf-inference',
      name: 'Hugging Face Inference (hf-inference)',
      description: 'Hugging Face tarafından barındırılan sınıflandırma, özetleme, embedding ve ses modelleri.',
      kind: 'huggingface_hosted',
      isPaidPotential: false,
      requiresApproval: false,
      approved: true,
      configured: true,
      endpointUrl: 'https://router.huggingface.co/hf-inference',
      status: 'ready',
      statusLabelTr: 'Bağlı',
      hardware: 'cloud',
      supportedTasks: ['classification', 'data-analysis', 'embedding', 'speech-to-text', 'text-to-speech', 'image-generation'],
      availableModels: liveInferenceModels.slice(0, 15),
      accountLabel: hfAccountLabel,
      quotaNote: hfIsPro
        ? 'PRO hesap doğrulandı (aylık HF kredisi dahil).'
        : 'Ücretsiz HF hesabı doğrulandı. Sağlayıcı bazlı ücretsiz erişim/kredi sınırı (402/429) canlı kontrol edilir.',
      errorMessage: null,
      checkedAt: now,
    });
  }

  // 2. Hugging Face Inference Providers Router (router.huggingface.co/v1)
  if (!hfToken) {
    engines.push({
      id: 'hf-router',
      name: 'Hugging Face Sağlayıcı Yönlendirici',
      description: 'router.huggingface.co/v1 üzerinden canlı barındırılan sohbet, kodlama ve görsel modeller.',
      kind: 'huggingface_hosted',
      isPaidPotential: true,
      requiresApproval: false,
      approved: true,
      configured: false,
      endpointUrl: 'https://router.huggingface.co/v1',
      status: 'unconfigured',
      statusLabelTr: 'HF_TOKEN Bekleniyor',
      hardware: 'none',
      supportedTasks: ['chat', 'text-generation', 'coding', 'data-analysis', 'classification', 'embedding', 'image-generation'],
      availableModels: liveRouterModels.slice(0, 20),
      accountLabel: null,
      quotaNote: 'Canlı barındırılan modeller listeleniyor. API çağrısı için sunucuda HF_TOKEN gereklidir (ücretsiz HF hesaplarında partner sağlayıcı kredisi 0 $ olabilir).',
      errorMessage: null,
      checkedAt: now,
    });
  } else if (!hfTokenValid) {
    engines.push({
      id: 'hf-router',
      name: 'Hugging Face Sağlayıcı Yönlendirici',
      description: 'router.huggingface.co/v1 üzerinden canlı barındırılan sohbet ve kodlama modelleri.',
      kind: 'huggingface_hosted',
      isPaidPotential: true,
      requiresApproval: false,
      approved: true,
      configured: true,
      endpointUrl: 'https://router.huggingface.co/v1',
      status: 'error',
      statusLabelTr: 'Erişim Hatası',
      hardware: 'none',
      supportedTasks: [],
      availableModels: liveRouterModels.slice(0, 20),
      accountLabel: null,
      quotaNote: hfAuthError || 'HF_TOKEN geçersiz.',
      errorMessage: hfAuthError,
      checkedAt: now,
    });
  } else {
    // Check live router /models availability
    let routerStatus: EngineInfo['status'] = 'ready';
    let routerLabel = 'Bağlı';
    let routerError: string | null = null;
    try {
      const rRes = await fetch('https://router.huggingface.co/v1/models', {
        headers: { Authorization: `Bearer ${hfToken}` },
        signal: AbortSignal.timeout(5000),
      });
      if (rRes.status === 402) {
        routerStatus = 'payment_required';
        routerLabel = 'Kredi Gerekli (402)';
        routerError = 'Hugging Face ücretsiz hesaplarında partner sağlayıcılar için kredi bulunmayabilir.';
      } else if (rRes.status === 429) {
        routerStatus = 'quota_limited';
        routerLabel = 'Kota Sınırlı (429)';
      } else if (!rRes.ok) {
        routerStatus = 'error';
        routerLabel = `Erişim Hatası (${rRes.status})`;
        routerError = rRes.statusText;
      } else {
        const json = (await rRes.json()) as { data?: Array<{ id?: string }> };
        if (Array.isArray(json.data) && json.data.length > 0) {
          liveRouterModels = Array.from(new Set([...json.data.map((m) => String(m.id || '')).filter(Boolean), ...liveRouterModels]));
        }
      }
    } catch (err) {
      routerStatus = 'offline';
      routerLabel = 'Çevrimdışı';
      routerError = err instanceof Error ? err.message : 'Bağlantı kurulamadı.';
    }

    engines.push({
      id: 'hf-router',
      name: 'Hugging Face Sağlayıcı Yönlendirici',
      description: 'router.huggingface.co/v1 üzerinden canlı barındırılan sohbet ve kodlama modelleri.',
      kind: 'huggingface_hosted',
      isPaidPotential: !hfIsPro,
      requiresApproval: false,
      approved: true,
      configured: true,
      endpointUrl: 'https://router.huggingface.co/v1',
      status: routerStatus,
      statusLabelTr: routerLabel,
      hardware: routerStatus === 'ready' ? 'cloud' : 'none',
      supportedTasks: ['chat', 'text-generation', 'coding', 'data-analysis', 'classification', 'embedding'],
      availableModels: liveRouterModels.slice(0, 30),
      accountLabel: hfAccountLabel,
      quotaNote: hfIsPro
        ? 'PRO hesap kredisiyle canlı sağlayıcılar kullanılabilir.'
        : 'Ücretsiz HF hesabında partner sağlayıcılar 402 (kredi gerekli) döndürebilir. Ücretli geçiş yapılmaz.',
      errorMessage: routerError,
      checkedAt: now,
    });
  }

  // 3. Optional Gemini Cloud Alternative (NEVER forced, NEVER auto-enabled without user opt-in)
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const hasGeminiKey = Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY');
  if (!hasGeminiKey) {
    engines.push({
      id: 'gemini',
      name: 'Gemini Bulut (İsteğe Bağlı)',
      description: 'Zorunlu değildir; Hugging Face önceliğini değiştirmez.',
      kind: 'optional_cloud',
      isPaidPotential: true,
      requiresApproval: true,
      approved: false,
      configured: false,
      endpointUrl: null,
      status: 'unconfigured',
      statusLabelTr: 'Devre Dışı',
      hardware: 'none',
      supportedTasks: [],
      availableModels: [],
      quotaNote: 'İsteğe bağlı alternatif tanımlanmamış.',
      errorMessage: null,
      checkedAt: now,
    });
  } else if (!config.allowGeminiFallback) {
    engines.push({
      id: 'gemini',
      name: 'Gemini Bulut (İsteğe Bağlı)',
      description: 'Yalnızca açıkça etkinleştirirseniz kullanılır. Otomatik geçiş yapılmaz.',
      kind: 'optional_cloud',
      isPaidPotential: true,
      requiresApproval: true,
      approved: false,
      configured: true,
      endpointUrl: null,
      status: 'approval_required',
      statusLabelTr: 'Kapalı (İsteğe Bağlı)',
      hardware: 'none',
      supportedTasks: ['chat', 'text-generation', 'coding', 'image-understanding', 'video-understanding'],
      availableModels: [],
      quotaNote: 'Kullanıcı onayı olmadan çağrılmaz.',
      errorMessage: null,
      checkedAt: now,
    });
  } else {
    try {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(geminiKey)}&pageSize=40`,
        { signal: AbortSignal.timeout(5000) },
      );
      if (apiRes.status === 429) {
        engines.push({
          id: 'gemini',
          name: 'Gemini Bulut (İsteğe Bağlı)',
          description: 'Dinamik doğrulanan isteğe bağlı alternatif.',
          kind: 'optional_cloud',
          isPaidPotential: true,
          requiresApproval: true,
          approved: true,
          configured: true,
          endpointUrl: null,
          status: 'quota_limited',
          statusLabelTr: 'Kota Sınırlı',
          hardware: 'cloud',
          supportedTasks: [],
          availableModels: [],
          quotaNote: 'API kotası doldu (HTTP 429).',
          errorMessage: 'Kota sınırı aşıldı.',
          checkedAt: now,
        });
      } else if (!apiRes.ok) {
        engines.push({
          id: 'gemini',
          name: 'Gemini Bulut (İsteğe Bağlı)',
          description: 'Dinamik doğrulanan isteğe bağlı alternatif.',
          kind: 'optional_cloud',
          isPaidPotential: true,
          requiresApproval: true,
          approved: true,
          configured: true,
          endpointUrl: null,
          status: 'error',
          statusLabelTr: 'Erişim Hatası',
          hardware: 'none',
          supportedTasks: [],
          availableModels: [],
          quotaNote: `HTTP ${apiRes.status}`,
          errorMessage: `Doğrulama başarısız (HTTP ${apiRes.status}).`,
          checkedAt: now,
        });
      } else {
        const data = (await apiRes.json()) as { models?: Array<{ name?: string }> };
        const usable = (data.models ?? [])
          .map((m) => (m.name || '').replace(/^models\//, ''))
          .filter((id) => {
            const lower = id.toLowerCase();
            if (!id || lower.includes('gemini-1.5') || lower.includes('gemini-2.0') || lower === 'gemini-pro') return false;
            if (!config.allowPaidApis && isPaidGeminiModel(id)) return false;
            return true;
          });
        const sorted = Array.from(new Set(usable)).sort((a, b) =>
          (a.includes('gemini-helium') ? 0 : 1) - (b.includes('gemini-helium') ? 0 : 1) || a.localeCompare(b),
        );
        engines.push({
          id: 'gemini',
          name: 'Gemini Bulut (İsteğe Bağlı)',
          description: 'API üzerinden dinamik doğrulanan isteğe bağlı alternatif.',
          kind: 'optional_cloud',
          isPaidPotential: true,
          requiresApproval: true,
          approved: true,
          configured: true,
          endpointUrl: null,
          status: sorted.length > 0 ? 'ready' : 'error',
          statusLabelTr: sorted.length > 0 ? 'Doğrulandı (İsteğe Bağlı)' : 'Erişilebilir Model Yok',
          hardware: sorted.length > 0 ? 'cloud' : 'none',
          supportedTasks: sorted.length > 0 ? ['chat', 'text-generation', 'coding', 'image-understanding', 'video-understanding'] : [],
          availableModels: sorted.slice(0, 20),
          quotaNote: `${sorted.length} model doğrulandı${config.allowPaidApis ? ' (ücretli onaylı)' : ' (ücretli modeller kapalı)'}.`,
          errorMessage: null,
          checkedAt: now,
        });
      }
    } catch (err) {
      engines.push({
        id: 'gemini',
        name: 'Gemini Bulut (İsteğe Bağlı)',
        description: 'Dinamik doğrulanan isteğe bağlı alternatif.',
        kind: 'optional_cloud',
        isPaidPotential: true,
        requiresApproval: true,
        approved: true,
        configured: true,
        endpointUrl: null,
        status: 'offline',
        statusLabelTr: 'Çevrimdışı',
        hardware: 'none',
        supportedTasks: [],
        availableModels: [],
        quotaNote: 'Erişim testi başarısız.',
        errorMessage: err instanceof Error ? err.message : 'Bağlantı hatası.',
        checkedAt: now,
      });
    }
  }

  return engines;
}

export async function routeTask(params: {
  task: string;
  requestedModelId?: string;
  requestedEngineId?: EngineId;
  autoRouting: boolean;
  config: EngineRuntimeConfig;
}): Promise<{ decision: RouteDecision; engines: EngineInfo[] }> {
  const engines = await probeAllEngines(params.config);
  const byId = new Map<EngineId, EngineInfo>(engines.map((e) => [e.id, e]));

  // Strictly prioritize Hugging Face hosted providers over any optional alternative!
  const hfRouter = byId.get('hf-router');
  const hfInference = byId.get('hf-inference');
  const gemini = byId.get('gemini');

  const readyEngines = [hfInference, hfRouter, gemini].filter(
    (e): e is EngineInfo => Boolean(e && e.status === 'ready' && e.supportedTasks.includes(params.task)),
  );

  // If user requested a specific Hugging Face model, check its real live providers first
  let requestedProviders: string[] = [];
  if (params.requestedModelId && params.requestedModelId.includes('/')) {
    try {
      const detail = await getHuggingFaceModelDetail(params.requestedModelId);
      requestedProviders = detail.providers.filter((p) => p.status === 'live').map((p) => p.provider);
    } catch {
      requestedProviders = [];
    }
  }

  const alternatives: RouteDecision['alternatives'] = readyEngines.map((e) => ({
    modelId: e.availableModels[0] || params.requestedModelId || '',
    engineId: e.id,
    engineName: e.name,
    provider: e.id === 'hf-inference' ? 'hf-inference' : e.id === 'hf-router' ? 'auto' : undefined,
    noteTr: e.kind === 'huggingface_hosted' ? 'Hugging Face barındırılan' : 'İsteğe bağlı bulut alternatifi',
  }));

  // 1. Honor explicit manual engine choice if ready
  if (params.requestedEngineId) {
    const req = byId.get(params.requestedEngineId);
    if (req && req.status === 'ready' && req.supportedTasks.includes(params.task)) {
      const modelId = params.requestedModelId || req.availableModels[0] || '';
      if (modelId) {
        return {
          engines,
          decision: {
            task: params.task,
            requestedModelId: params.requestedModelId || null,
            selectedModelId: modelId,
            selectedEngineId: req.id,
            selectedEngineName: req.name,
            selectedProvider: requestedProviders[0] || (req.id === 'hf-inference' ? 'hf-inference' : 'auto'),
            hardware: 'cloud',
            status: 'ready',
            fallbackUsed: false,
            fallbackReasonTr: null,
            alternatives,
            errorTr: null,
          },
        };
      }
    }
  }

  // 2. Smart Hugging Face routing (never silently switch to paid/optional Gemini!)
  const bestHf = readyEngines.find((e) => e.kind === 'huggingface_hosted');
  if (bestHf) {
    const chosenModel = params.requestedModelId?.trim() || bestHf.availableModels[0] || '';
    const hasLiveForRequested =
      !params.requestedModelId ||
      !params.requestedModelId.includes('/') ||
      requestedProviders.length > 0;

    if (!hasLiveForRequested) {
      return {
        engines,
        decision: {
          task: params.task,
          requestedModelId: params.requestedModelId || null,
          selectedModelId: null,
          selectedEngineId: bestHf.id,
          selectedEngineName: bestHf.name,
          selectedProvider: null,
          hardware: 'none',
          status: 'unconfigured',
          fallbackUsed: false,
          fallbackReasonTr: null,
          alternatives,
          errorTr: `"${params.requestedModelId}" modelinin Hugging Face üzerinde canlı barındırılan çıkarım sağlayıcısı yok. Sağlayıcısı olan bir model seçin.`,
        },
      };
    }

    return {
      engines,
      decision: {
        task: params.task,
        requestedModelId: params.requestedModelId || null,
        selectedModelId: chosenModel,
        selectedEngineId: bestHf.id,
        selectedEngineName: bestHf.name,
        selectedProvider: requestedProviders[0] || (bestHf.id === 'hf-inference' ? 'hf-inference' : 'auto'),
        hardware: 'cloud',
        status: 'ready',
        fallbackUsed: false,
        fallbackReasonTr: null,
        alternatives,
        errorTr: null,
      },
    };
  }

  // 3. Only if user EXPLICITLY enabled Gemini fallback in settings
  if (gemini && gemini.status === 'ready' && params.config.allowGeminiFallback && gemini.supportedTasks.includes(params.task)) {
    const chosenModel = gemini.availableModels[0] || '';
    return {
      engines,
      decision: {
        task: params.task,
        requestedModelId: params.requestedModelId || null,
        selectedModelId: chosenModel,
        selectedEngineId: 'gemini',
        selectedEngineName: gemini.name,
        selectedProvider: 'google-gemini',
        hardware: 'cloud',
        status: 'ready',
        fallbackUsed: Boolean(params.requestedModelId),
        fallbackReasonTr: 'HF_TOKEN yapılandırılmadığı veya HF sağlayıcısı erişilemediği için kullanıcı onaylı isteğe bağlı Gemini alternatifi seçildi.',
        alternatives,
        errorTr: null,
      },
    };
  }

  // 4. Honest status — explain clearly without asking for Ollama/GPU/GCS URLs!
  const hfMissingToken = !getHfToken();
  return {
    engines,
    decision: {
      task: params.task,
      requestedModelId: params.requestedModelId || null,
      selectedModelId: params.requestedModelId || null,
      selectedEngineId: null,
      selectedEngineName: 'Aktif Sağlayıcı Yok',
      selectedProvider: null,
      hardware: 'none',
      status: hfMissingToken ? 'unconfigured' : hfRouter?.status || 'error',
      fallbackUsed: false,
      fallbackReasonTr: null,
      alternatives: [],
      errorTr: hfMissingToken
        ? 'Canlı Hugging Face model kataloğu açık ve kullanılabilir. Modelleri doğrudan çalıştırmak için sunucu tarafında HF_TOKEN tanımlanması gerekir (ücretli servislere kendiliğinden geçiş yapılmaz).'
        : hfRouter?.errorMessage || 'Seçilen görev için şu an erişilebilir ücretsiz bir Hugging Face çıkarım sağlayıcısı bulunamadı.',
    },
  };
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export async function* streamChatWithEngine(params: {
  engine: EngineInfo;
  modelId: string;
  messages: ChatTurnMessage[];
  systemPrompt?: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  attachment?: { mimeType: string; dataBase64: string; name: string };
  signal?: AbortSignal;
}): AsyncGenerator<{ text?: string; provider?: string; fallbackNote?: string }> {
  const { engine, modelId, messages, systemPrompt, temperature, topP, maxTokens, attachment, signal } = params;

  if (engine.id === 'hf-router' || engine.id === 'hf-inference') {
    const token = getHfToken();
    if (!token) {
      throw new Error('Sunucuda HF_TOKEN tanımlı değil. Hugging Face çıkarım API çağrıları için HF_TOKEN gereklidir.');
    }

    // Discover real live providers for this exact model and attempt failover across them!
    let candidateSuffixes: string[] = [''];
    try {
      const detail = await getHuggingFaceModelDetail(modelId);
      const liveProvs = detail.providers
        .filter((p) => p.status === 'live')
        .map((p) => p.provider);
      if (liveProvs.length > 0) {
        candidateSuffixes = liveProvs.map((p) => `:${p}`);
      }
    } catch {
      // Fall back to default HF router auto selection
    }

    const payloadMessages = [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      ...messages.map((m) => ({ role: m.role, content: m.content })),
    ];

    let lastError = '';
    let paymentError = false;

    for (let i = 0; i < candidateSuffixes.length; i++) {
      const suffix = candidateSuffixes[i];
      const provName = suffix ? suffix.slice(1) : 'auto';
      const targetModel = `${modelId}${suffix}`;

      try {
        const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            model: targetModel,
            messages: payloadMessages,
            stream: true,
            ...(temperature !== undefined ? { temperature } : {}),
            ...(topP !== undefined ? { top_p: topP } : {}),
            ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
          }),
          signal,
        });

        if (res.status === 402) {
          paymentError = true;
          lastError = `Hugging Face sağlayıcısı (${provName}) ücretsiz kredi/bakiye yetersizliği nedeniyle HTTP 402 döndürdü.`;
          continue;
        }
        if (res.status === 429) {
          lastError = `Sağlayıcı (${provName}) kota sınırına ulaştı (HTTP 429).`;
          continue;
        }
        if (!res.ok || !res.body) {
          const errBody = await res.text().catch(() => '');
          lastError = `Sağlayıcı (${provName}) hatası (HTTP ${res.status})${errBody ? `: ${errBody.slice(0, 180)}` : ''}`;
          continue;
        }

        if (i > 0) {
          yield {
            provider: provName,
            fallbackNote: `İlk sağlayıcı erişilemediği için aynı modelin diğer canlı HF sağlayıcısına (${provName}) otomatik geçildi.`,
          };
        } else {
          yield { provider: provName };
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const dataStr = trimmed.slice(5).trim();
            if (dataStr === '[DONE]') return;
            try {
              const parsed = JSON.parse(dataStr) as { choices?: Array<{ delta?: { content?: string } }> };
              const text = parsed.choices?.[0]?.delta?.content;
              if (text) yield { text };
            } catch {
              // ignore heartbeat
            }
          }
        }
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = err instanceof Error ? err.message : 'Sağlayıcı bağlantı hatası.';
      }
    }

    if (paymentError) {
      throw new Error(`${lastError} Ücretli bir servise kendiliğinden geçiş yapılmadı.`);
    }
    throw new Error(lastError || 'Bu model için çalışan bir Hugging Face sağlayıcısı bulunamadı.');
  }

  if (engine.id === 'gemini') {
    const ai = getGeminiClient();
    if (!ai) throw new Error('GEMINI_API_KEY yapılandırılmadı.');
    const historyTranscript = messages
      .slice(0, -1)
      .map((m) => `${m.role === 'user' ? 'Kullanıcı' : 'Asistan'}: ${m.content}`)
      .join('\n\n');
    const lastMsg = messages[messages.length - 1]?.content || '';
    const finalPrompt = historyTranscript ? `${historyTranscript}\n\nKullanıcı: ${lastMsg}` : lastMsg;

    const input = attachment
      ? [
          {
            type: (attachment.mimeType.startsWith('image/')
              ? 'image'
              : attachment.mimeType.startsWith('audio/')
                ? 'audio'
                : attachment.mimeType.startsWith('video/')
                  ? 'video'
                  : 'document') as 'image' | 'audio' | 'video' | 'document',
            mime_type: attachment.mimeType,
            data: attachment.dataBase64,
          },
          { type: 'text' as const, text: finalPrompt },
        ]
      : finalPrompt;

    const stream = await ai.interactions.create({
      model: modelId,
      input,
      ...(systemPrompt ? { system_instruction: systemPrompt } : {}),
      stream: true,
      store: false,
    });

    for await (const event of stream) {
      if (signal?.aborted) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        yield { text: event.delta.text, provider: 'google-gemini' };
      }
    }
    return;
  }

  throw new Error(`${engine.name} sohbet akışını desteklemiyor.`);
}

export async function runHfTaskInference(params: {
  modelId: string;
  task: 'classification' | 'summarization' | 'embedding' | 'image-generation' | 'speech-to-text';
  input: string | Buffer;
  contentType?: string;
}): Promise<{ ok: true; data: unknown; contentType: string; provider: string } | { ok: false; status: number; error: string }> {
  const token = getHfToken();
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Hugging Face çıkarım çağrısı için sunucuda HF_TOKEN gereklidir. Katalog tarama ücretsiz ve açıktır.',
    };
  }
  const encoded = params.modelId.split('/').map(encodeURIComponent).join('/');
  const endpoint = `https://router.huggingface.co/hf-inference/models/${encoded}`;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': params.contentType || 'application/json',
      },
      body: typeof params.input === 'string' ? JSON.stringify({ inputs: params.input }) : new Uint8Array(params.input),
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status === 402) {
      return { ok: false, status: 402, error: 'Hugging Face ücretsiz hesabında bu çıkarım için kredi bulunmuyor (HTTP 402). Ücretli servise otomatik geçiş yapılmadı.' };
    }
    if (res.status === 429) {
      return { ok: false, status: 429, error: 'Hugging Face hız/kota sınırına ulaşıldı (HTTP 429).' };
    }
    if (res.status === 503) {
      return { ok: false, status: 503, error: 'Model Hugging Face üzerinde yükleniyor (503). Birkaç saniye sonra tekrar deneyin.' };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: `HF Inference hatası (${res.status}): ${txt.slice(0, 200)}` };
    }
    const ct = res.headers.get('content-type') || 'application/json';
    if (ct.startsWith('image/') || ct.startsWith('audio/')) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { ok: true, data: buf, contentType: ct, provider: 'hf-inference' };
    }
    return { ok: true, data: await res.json(), contentType: ct, provider: 'hf-inference' };
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : 'HF Inference bağlantı hatası.' };
  }
}

export async function runMultimodalAnalysis(params: {
  engine: EngineInfo;
  modelId: string;
  prompt: string;
  mimeType: string;
  dataBase64: string;
  systemPrompt?: string;
}): Promise<string> {
  if (params.engine.id === 'gemini') {
    const ai = getGeminiClient();
    if (!ai) throw new Error('GEMINI_API_KEY yapılandırılmadı.');
    const mediaType = params.mimeType.startsWith('image/')
      ? 'image'
      : params.mimeType.startsWith('audio/')
        ? 'audio'
        : params.mimeType.startsWith('video/')
          ? 'video'
          : 'document';
    const interaction = await ai.interactions.create({
      model: params.modelId,
      input: [
        { type: mediaType, mime_type: params.mimeType, data: params.dataBase64 },
        { type: 'text', text: params.prompt },
      ],
      ...(params.systemPrompt ? { system_instruction: params.systemPrompt } : {}),
      store: false,
    });
    return interaction.output_text || 'Yanıt metni üretilmedi.';
  }

  if (params.engine.id === 'hf-router' || params.engine.id === 'hf-inference') {
    const token = getHfToken();
    if (!token) throw new Error('Sunucuda HF_TOKEN tanımlı değil.');
    const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: params.modelId,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: params.prompt },
              { type: 'image_url', image_url: { url: `data:${params.mimeType};base64,${params.dataBase64}` } },
            ],
          },
        ],
        max_tokens: 1024,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status === 402) throw new Error('Hugging Face hesabında bu analiz için kredi yok (HTTP 402).');
    if (!res.ok) throw new Error(`HF görsel analiz hatası (HTTP ${res.status}).`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content || 'Yanıt üretilmedi.';
  }

  throw new Error(`${params.engine.name} çoklu ortam analizi için desteklenmiyor.`);
}
