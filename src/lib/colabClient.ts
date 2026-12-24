export interface ColabHardwareInfo {
  cuda_available: boolean;
  gpu_name: string | null;
  vram_total_mb: number;
  vram_used_mb: number;
  vram_free_mb: number;
  ram_total_mb: number;
  ram_available_mb: number;
  disk_free_gb: number;
  bitsandbytes_available: boolean;
  torch_version: string;
}

export interface ColabStatusPayload {
  ok?: boolean;
  status: 'idle' | 'downloading' | 'loading' | 'ready' | 'generating' | 'error';
  progress: number;
  message: string;
  error: string | null;
  active_model: string | null;
  loading_model?: string | null;
  quantization: string | null;
  device: string;
  is_loading: boolean;
  is_generating: boolean;
  last_latency_ms: number | null;
  hardware?: ColabHardwareInfo;
}

export type ColabQuantOption = 'auto' | '4bit' | '8bit' | 'fp16' | 'fp32';
export type ColabCatalogCat = 'recommended' | 'chat' | 'coding' | 'uncensored' | 'small' | 'medium' | 'all';

interface PersistedColabPrefs {
  baseUrl: string;
  selectedModelId: string;
  quantization: ColabQuantOption;
  preferForChat: boolean;
  catalogCategory: ColabCatalogCat;
}

const PREFS_KEY = 'tgai_colab_prefs_v1';

function loadPrefs(): PersistedColabPrefs {
  const defaults: PersistedColabPrefs = {
    baseUrl: '',
    selectedModelId: 'Qwen/Qwen2.5-3B-Instruct',
    quantization: 'auto',
    preferForChat: false,
    catalogCategory: 'recommended',
  };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedColabPrefs>;
    return {
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      selectedModelId:
        typeof parsed.selectedModelId === 'string' && parsed.selectedModelId.trim()
          ? parsed.selectedModelId
          : defaults.selectedModelId,
      quantization:
        parsed.quantization && ['auto', '4bit', '8bit', 'fp16', 'fp32'].includes(parsed.quantization)
          ? parsed.quantization
          : 'auto',
      preferForChat: Boolean(parsed.preferForChat),
      catalogCategory:
        parsed.catalogCategory &&
        ['recommended', 'chat', 'coding', 'uncensored', 'small', 'medium', 'all'].includes(parsed.catalogCategory)
          ? parsed.catalogCategory
          : 'recommended',
    };
  } catch {
    return defaults;
  }
}

function savePrefs(prefs: PersistedColabPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export interface ColabState {
  connected: boolean;
  savedKeyOnServer: boolean;
  envKeyConfigured: boolean;
  autoConnecting: boolean;
  baseUrl: string;
  apiKey: string;
  selectedModelId: string;
  quantization: ColabQuantOption;
  catalogCategory: ColabCatalogCat;
  lastStatus: ColabStatusPayload | null;
  errorMessage: string | null;
  lastFeedback: string | null;
  preferForChat: boolean;
}

type Listener = (state: ColabState) => void;

/**
 * Optional Google Colab GPU worker client.
 * - Non-secret preferences (URL, selected model, quantization, chat preference, category) persist in localStorage.
 * - Bearer API key is read from server-side Colab_API_Key secret or stored behind an HttpOnly session cookie so page reloads, mobile tab switches, and server restarts reconnect automatically without writing secrets to browser storage.
 */
class ColabClient {
  private state: ColabState;
  private listeners = new Set<Listener>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeStreamAbort: AbortController | null = null;
  private triedAutoConnect = false;

  constructor() {
    const prefs = loadPrefs();
    this.state = {
      connected: false,
      savedKeyOnServer: false,
      envKeyConfigured: false,
      autoConnecting: false,
      baseUrl: prefs.baseUrl,
      apiKey: '',
      selectedModelId: prefs.selectedModelId,
      quantization: prefs.quantization,
      catalogCategory: prefs.catalogCategory,
      lastStatus: null,
      errorMessage: null,
      lastFeedback: null,
      preferForChat: prefs.preferForChat,
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => {
      this.listeners.delete(fn);
    };
  }

  getState(): ColabState {
    return this.state;
  }

  private persistPrefs() {
    savePrefs({
      baseUrl: this.state.baseUrl,
      selectedModelId: this.state.selectedModelId,
      quantization: this.state.quantization,
      preferForChat: this.state.preferForChat,
      catalogCategory: this.state.catalogCategory,
    });
  }

  private emit(patch: Partial<ColabState>, persist = false) {
    this.state = { ...this.state, ...patch };
    if (persist) this.persistPrefs();
    for (const fn of this.listeners) fn(this.state);
  }

  setBaseUrlDraft(baseUrl: string) {
    this.emit({ baseUrl }, true);
  }

  setApiKeyDraft(apiKey: string) {
    this.emit({ apiKey }, false);
  }

  setSelectedModel(selectedModelId: string, quantization?: ColabQuantOption) {
    this.emit(
      {
        selectedModelId,
        ...(quantization ? { quantization } : {}),
      },
      true,
    );
  }

  setQuantization(quantization: ColabQuantOption) {
    this.emit({ quantization }, true);
  }

  setCatalogCategory(catalogCategory: ColabCatalogCat) {
    this.emit({ catalogCategory }, true);
  }

  setFeedback(lastFeedback: string | null) {
    this.emit({ lastFeedback }, false);
  }

  setPreferForChat(prefer: boolean) {
    this.emit({ preferForChat: prefer }, true);
  }

  private buildCredBody(override?: { baseUrl?: string; apiKey?: string }): Record<string, string> {
    const cleanUrl = (override?.baseUrl ?? this.state.baseUrl).trim().replace(/\/+$/, '');
    const cleanKey = (override?.apiKey ?? this.state.apiKey).trim();
    const out: Record<string, string> = {};
    if (cleanUrl) out.baseUrl = cleanUrl;
    if (cleanKey) out.apiKey = cleanKey;
    return out;
  }

  async ensureSessionChecked(): Promise<void> {
    if (this.state.autoConnecting) return;
    if (this.state.connected) {
      await this.refreshStatus();
      return;
    }
    this.triedAutoConnect = false;
    await this.autoConnect();
  }

  async autoConnect(): Promise<void> {
    if (this.triedAutoConnect) return;
    this.triedAutoConnect = true;
    this.emit({ autoConnecting: true }, false);
    try {
      const qs = this.state.baseUrl.trim()
        ? `?baseUrl=${encodeURIComponent(this.state.baseUrl.trim().replace(/\/+$/, ''))}`
        : '';
      const res = await fetch(`/api/colab/session${qs}`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!res.ok) {
        this.emit({ autoConnecting: false }, false);
        return;
      }
      const data = (await res.json()) as {
        saved?: boolean;
        connected?: boolean;
        envKeyConfigured?: boolean;
        baseUrl?: string;
        status?: ColabStatusPayload;
        error?: string;
      };
      const envKeyConfigured = Boolean(data.envKeyConfigured);
      if (!data.saved) {
        this.emit({ autoConnecting: false, savedKeyOnServer: false, envKeyConfigured }, false);
        return;
      }

      const resolvedUrl = data.baseUrl || this.state.baseUrl;
      if (data.connected && data.status) {
        const hw = data.status.hardware;
        const msg = `Kayıtlı Colab GPU oturumuna otomatik bağlanıldı: ${hw?.gpu_name || 'CPU'} (${hw?.vram_total_mb || 0} MB VRAM, ${hw?.ram_available_mb || 0} MB boş RAM).`;
        this.emit(
          {
            autoConnecting: false,
            savedKeyOnServer: true,
            envKeyConfigured,
            connected: true,
            baseUrl: resolvedUrl,
            apiKey: '',
            lastStatus: data.status,
            errorMessage: null,
            lastFeedback: data.status.is_loading ? data.status.message : msg,
            ...(data.status.active_model
              ? { selectedModelId: data.status.active_model, preferForChat: true }
              : {}),
          },
          true,
        );
        if (data.status.is_loading) {
          this.startPolling();
        }
      } else {
        const msg = data.error || 'Kayıtlı Colab sunucusuna şu anda ulaşılamıyor.';
        this.emit(
          {
            autoConnecting: false,
            savedKeyOnServer: true,
            envKeyConfigured,
            connected: false,
            baseUrl: resolvedUrl,
            errorMessage: msg,
            lastFeedback: msg,
          },
          true,
        );
      }
    } catch {
      this.emit({ autoConnecting: false }, false);
    }
  }

  disconnect() {
    this.stopPolling();
    this.stopGeneration();
    void fetch('/api/colab/disconnect', {
      method: 'POST',
      credentials: 'include',
    })
      .then((r) => r.json())
      .then((d: { envKeyConfigured?: boolean }) => {
        if (typeof d.envKeyConfigured === 'boolean') {
          this.emit({ envKeyConfigured: d.envKeyConfigured }, false);
        }
      })
      .catch(() => {});
    this.emit(
      {
        connected: false,
        savedKeyOnServer: false,
        apiKey: '',
        lastStatus: null,
        errorMessage: null,
        lastFeedback: this.state.envKeyConfigured
          ? 'Colab bağlantısı kesildi. Sistem Colab_API_Key ayarı ve URL tercihiniz korundu.'
          : 'Colab bağlantısı ve kayıtlı oturum anahtarı temizlendi. URL ve model tercihleriniz korundu.',
        preferForChat: false,
      },
      true,
    );
  }

  async connect(baseUrl: string, apiKey: string): Promise<ColabStatusPayload> {
    const cleanUrl = baseUrl.trim().replace(/\/+$/, '');
    const cleanKey = apiKey.trim();
    this.emit({ baseUrl: cleanUrl, apiKey: cleanKey, errorMessage: null }, true);

    const payload = this.buildCredBody({ baseUrl: cleanUrl, apiKey: cleanKey });
    const res = await fetch('/api/colab/health', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as ColabStatusPayload & {
      error?: string;
      saved?: boolean;
      envKeyConfigured?: boolean;
      baseUrl?: string;
    };
    if (!res.ok) {
      const msg = data.error || `Colab bağlantı hatası (HTTP ${res.status})`;
      this.emit({ connected: false, errorMessage: msg, lastFeedback: msg });
      throw new Error(msg);
    }

    const hw = data.hardware;
    const msg = `Bağlantı başarılı: ${hw?.gpu_name || 'CPU'} (${hw?.vram_total_mb || 0} MB VRAM, ${hw?.ram_available_mb || 0} MB boş RAM).`;
    this.emit(
      {
        connected: true,
        savedKeyOnServer: Boolean(data.saved ?? true),
        ...(typeof data.envKeyConfigured === 'boolean' ? { envKeyConfigured: data.envKeyConfigured } : {}),
        baseUrl: data.baseUrl || cleanUrl,
        apiKey: '',
        lastStatus: data,
        errorMessage: null,
        lastFeedback: data.is_loading ? data.message : msg,
        ...(data.active_model
          ? { selectedModelId: data.active_model, preferForChat: true }
          : {}),
      },
      true,
    );
    if (data.is_loading) {
      this.startPolling();
    }
    return data;
  }

  async refreshStatus(): Promise<ColabStatusPayload | null> {
    if (!this.state.baseUrl && !this.state.savedKeyOnServer) return null;
    if (!this.state.apiKey && !this.state.savedKeyOnServer && !this.state.envKeyConfigured) return null;
    const wasLoading = Boolean(this.state.lastStatus?.is_loading);
    try {
      const res = await fetch('/api/colab/status', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildCredBody()),
      });
      const data = (await res.json()) as ColabStatusPayload & { error?: string };
      if (!res.ok) {
        const msg = data.error || `Durum alınamadı (HTTP ${res.status})`;
        this.emit({ errorMessage: msg });
        return null;
      }

      const patch: Partial<ColabState> = {
        lastStatus: data,
        errorMessage: data.status === 'error' ? data.error || data.message : null,
      };
      if (data.is_loading) {
        patch.lastFeedback = data.message;
      } else if (wasLoading && data.status === 'ready' && data.active_model) {
        patch.lastFeedback = `"${data.active_model}" (${(data.quantization || '').toUpperCase()}) hazır! Sohbette otomatik seçildi.`;
        patch.selectedModelId = data.active_model;
        patch.preferForChat = true;
      } else if (wasLoading && data.status === 'error') {
        patch.lastFeedback = data.error || data.message;
      }
      this.emit(patch, Boolean(wasLoading && data.status === 'ready' && data.active_model));

      if (!data.is_loading && this.pollTimer) {
        this.stopPolling();
      }
      return data;
    } catch (err) {
      this.emit({
        errorMessage: err instanceof Error ? err.message : 'Colab bağlantısı koptu.',
      });
      return null;
    }
  }

  private startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      void this.refreshStatus();
    }, 1500);
  }

  private stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async loadModel(params: {
    modelId: string;
    quantization?: ColabQuantOption;
    trustRemoteCode?: boolean;
  }): Promise<ColabStatusPayload> {
    if (!this.state.connected) {
      throw new Error('Önce Google Colab sunucusuna bağlanın.');
    }
    const cleanModel = params.modelId.trim();
    const quant = params.quantization || 'auto';
    this.emit({ selectedModelId: cleanModel, quantization: quant, preferForChat: true }, true);

    const res = await fetch('/api/colab/load', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...this.buildCredBody(),
        modelId: cleanModel,
        quantization: quant,
        trustRemoteCode: Boolean(params.trustRemoteCode),
      }),
    });
    const data = (await res.json()) as ColabStatusPayload & { error?: string };
    if (!res.ok) {
      const msg = data.error || `Model yükleme başlatılamadı (HTTP ${res.status})`;
      this.emit({ errorMessage: msg, lastFeedback: msg });
      throw new Error(msg);
    }
    this.emit({
      lastStatus: data,
      errorMessage: null,
      lastFeedback: `"${cleanModel}" (${quant.toUpperCase()}) Colab üzerinde indirilip yükleniyor. İlerleme otomatik güncellenir.`,
    });
    this.startPolling();
    return data;
  }

  async unloadModel(): Promise<void> {
    if (!this.state.connected) return;
    const res = await fetch('/api/colab/unload', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(this.buildCredBody()),
    });
    const data = (await res.json()) as ColabStatusPayload & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || 'Bellek boşaltılamadı.');
    }
    this.emit({ lastStatus: data, errorMessage: null, lastFeedback: 'Colab belleği temizlendi.' });
  }

  stopGeneration() {
    if (this.activeStreamAbort) {
      this.activeStreamAbort.abort();
      this.activeStreamAbort = null;
    }
    if (this.state.connected) {
      void fetch('/api/colab/stop', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildCredBody()),
      }).catch(() => {});
    }
  }

  async streamChat(params: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    systemPrompt?: string;
    temperature?: number;
    topP?: number;
    maxTokens?: number | null;
    repetitionPenalty?: number;
    enableThinking?: boolean;
    responseLanguage?: 'tr' | 'auto';
    onDelta: (text: string) => void;
  }): Promise<{ finalText: string; latencyMs: number; modelId: string; device: string }> {
    if (!this.state.connected) {
      throw new Error('Google Colab GPU bağlantısı aktif değil.');
    }
    const ac = new AbortController();
    this.activeStreamAbort = ac;
    const started = Date.now();
    let finalText = '';
    let modelId = this.state.lastStatus?.active_model || 'colab-model';
    let device = this.state.lastStatus?.device || 'colab-gpu';

    try {
      const res = await fetch('/api/colab/chat', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.buildCredBody(),
          messages: params.messages,
          systemPrompt: params.systemPrompt,
          temperature: params.temperature ?? 0.7,
          topP: params.topP ?? 0.9,
          maxTokens:
            params.maxTokens && params.maxTokens > 0 ? Math.round(params.maxTokens) : null,
          repetitionPenalty: params.repetitionPenalty ?? 1.05,
          enableThinking: params.enableThinking ?? false,
          responseLanguage: params.responseLanguage ?? 'tr',
        }),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => '');
        throw new Error(errText.slice(0, 260) || `Colab sohbet hatası (HTTP ${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) {
            currentEvent = 'message';
            continue;
          }
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
            continue;
          }
          if (line.startsWith('data:')) {
            const payloadStr = line.slice(5).trim();
            if (!payloadStr || payloadStr === '[DONE]') continue;
            const parsed = JSON.parse(payloadStr) as {
              text?: string;
              message?: string;
              model_id?: string;
              device?: string;
            };
            if (currentEvent === 'delta' && parsed.text) {
              finalText += parsed.text;
              params.onDelta(parsed.text);
            } else if (currentEvent === 'error') {
              throw new Error(parsed.message || 'Colab yanıt akışı hatası.');
            } else if (currentEvent === 'done') {
              if (parsed.model_id) modelId = parsed.model_id;
              if (parsed.device) device = parsed.device;
            }
          }
        }
      }

      return { finalText, latencyMs: Date.now() - started, modelId, device };
    } finally {
      if (this.activeStreamAbort === ac) {
        this.activeStreamAbort = null;
      }
      void this.refreshStatus();
    }
  }
}

export const colabClient = new ColabClient();
