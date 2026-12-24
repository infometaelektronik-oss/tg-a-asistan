import { useCallback, useEffect, useState } from 'react';
import {
  Cpu,
  Download,
  ExternalLink,
  Loader2,
  Play,
  PlugZap,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Unplug,
} from 'lucide-react';
import {
  colabClient,
  type ColabCatalogCat,
  type ColabQuantOption,
  type ColabState,
} from '../lib/colabClient.ts';

interface ColabModelCandidate {
  id: string;
  author: string;
  name: string;
  pipelineTag: string;
  downloads: number;
  likes: number;
  license: string;
  paramsBillions: number | null;
  paramsLabel: string;
  estimatedVram4bitMb: number | null;
  estimatedVramFp16Mb: number | null;
  recommendedQuant: '4bit' | 'fp16' | 'fp32';
  fitStatus: 'fits' | 'tight' | 'too_large' | 'unknown';
  fitLabelTr: string;
  categoryTags: string[];
  repoUrl: string;
}

const CAT_TABS: Array<{ id: ColabCatalogCat; label: string }> = [
  { id: 'recommended', label: 'T4 Uyumlu' },
  { id: 'chat', label: 'Sohbet' },
  { id: 'coding', label: 'Kodlama' },
  { id: 'uncensored', label: 'Sansürsüz' },
  { id: 'small', label: 'Hafif (≤3.5B)' },
  { id: 'medium', label: 'Orta (4–9B)' },
  { id: 'all', label: 'Tümü' },
];

function fmtCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function ColabGpuPanel() {
  const [state, setState] = useState<ColabState>(colabClient.getState());
  const [busy, setBusy] = useState(false);
  const [editingKey, setEditingKey] = useState(false);

  // Live Hugging Face Colab model discovery state
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<ColabModelCandidate[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [vramBudgetMb, setVramBudgetMb] = useState<number>(Math.round(14913 * 0.88));

  useEffect(() => {
    const unsub = colabClient.subscribe(setState);
    // Refresh live stats or re-check persisted server session whenever Settings opens
    void colabClient.ensureSessionChecked();
    return unsub;
  }, []);

  const hw = state.lastStatus?.hardware;
  const effectiveVramMb = hw?.vram_total_mb && hw.vram_total_mb > 0 ? hw.vram_total_mb : 14913;
  const effectiveHasBnb = hw ? hw.bitsandbytes_available : true;

  const fetchCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const qs = new URLSearchParams({
        category: state.catalogCategory,
        vramTotalMb: String(effectiveVramMb),
        hasBnb: String(effectiveHasBnb),
        limit: '48',
      });
      if (query.trim()) qs.set('search', query.trim());
      const res = await fetch(`/api/colab/models?${qs.toString()}`);
      const data = (await res.json()) as { models?: ColabModelCandidate[]; vramBudgetMb?: number; error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCatalog(Array.isArray(data.models) ? data.models : []);
      if (data.vramBudgetMb) setVramBudgetMb(data.vramBudgetMb);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Model listesi alınamadı.');
    } finally {
      setCatalogLoading(false);
    }
  }, [state.catalogCategory, query, effectiveVramMb, effectiveHasBnb]);

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  const handleConnect = async () => {
    setBusy(true);
    try {
      await colabClient.connect(state.baseUrl, state.apiKey);
      setEditingKey(false);
    } catch {
      // error already stored inside colabClient state
    } finally {
      setBusy(false);
    }
  };

  const handleLoadSpecific = async (targetId: string, targetQuant: ColabQuantOption) => {
    colabClient.setSelectedModel(targetId, targetQuant);
    if (!state.connected) {
      colabClient.setFeedback(
        `Model seçildi: ${targetId} (${targetQuant.toUpperCase()}). Yüklemek için önce Colab'a bağlanın.`,
      );
      return;
    }
    setBusy(true);
    try {
      await colabClient.loadModel({ modelId: targetId, quantization: targetQuant });
    } catch {
      // error already stored inside colabClient state
    } finally {
      setBusy(false);
    }
  };

  const handleAutoPick = () => {
    const best = catalog.find((m) => m.fitStatus === 'fits') || catalog[0];
    if (!best) {
      colabClient.setFeedback('Uygun model bulunamadı.');
      return;
    }
    void handleLoadSpecific(best.id, best.recommendedQuant);
  };

  const handleUnload = async () => {
    setBusy(true);
    try {
      await colabClient.unloadModel();
    } catch (err) {
      colabClient.setFeedback(err instanceof Error ? err.message : 'Bellek boşaltılamadı.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h2 className="font-display text-sm font-semibold">
              Google Colab GPU Sunucusu (İsteğe Bağlı)
            </h2>
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            Colab URL, API anahtarı (güvenli sunucu oturumunda), seçili model ve tercihleriniz kaydedilir. Sayfa yenilendiğinde veya uygulama değiştirip döndüğünüzde otomatik bağlanır.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <a
            href="/api/colab/notebook"
            download="TG_AI_Colab_GPU.ipynb"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Colab Defteri (.ipynb)
          </a>
          <a
            href="/api/colab/script"
            download="tg_ai_colab_server.py"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Sunucu Kodu (.py)
          </a>
        </div>
      </div>

      {/* Connection Form */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <label className="space-y-1 text-xs">
          <span className="text-slate-500 block">Colab Tünel URL</span>
          <input
            type="url"
            placeholder="https://ornek.trycloudflare.com"
            value={state.baseUrl}
            onChange={(e) => colabClient.setBaseUrlDraft(e.target.value)}
            className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-transparent min-h-[38px]"
          />
        </label>
        <div className="space-y-1 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Colab API Key</span>
            {(state.envKeyConfigured || state.savedKeyOnServer) && (
              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                {state.envKeyConfigured ? 'Sırlardan Kayıtlı' : 'Sunucuda Kayıtlı'}
              </span>
            )}
          </div>
          {(state.envKeyConfigured || state.savedKeyOnServer) && !editingKey && !state.apiKey ? (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md border border-emerald-500/35 bg-emerald-500/5 min-h-[38px]">
              <span className="font-mono text-xs tracking-widest text-emerald-700 dark:text-emerald-300 select-none">
                ••••••••••••••••••••
              </span>
              <button
                type="button"
                onClick={() => setEditingKey(true)}
                className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 whitespace-nowrap"
              >
                Değiştir
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <input
                type="password"
                placeholder={
                  state.envKeyConfigured
                    ? 'Colab_API_Key yerine farklı anahtar girin'
                    : state.savedKeyOnServer
                      ? 'Yeni Colab API Key girin'
                      : 'Colab çıktısındaki anahtar'
                }
                value={state.apiKey}
                onChange={(e) => colabClient.setApiKeyDraft(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-transparent min-h-[38px]"
              />
              {(state.envKeyConfigured || state.savedKeyOnServer) && (
                <button
                  type="button"
                  onClick={() => {
                    colabClient.setApiKeyDraft('');
                    setEditingKey(false);
                  }}
                  className="px-2.5 py-2 text-[11px] rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap min-h-[38px]"
                >
                  Vazgeç
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {state.envKeyConfigured && (
        <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
          Colab API Key gizli ayarlardan (<span className="font-mono">Colab_API_Key</span>) kalıcı olarak okunuyor; tekrar girmenize gerek yok. Farklı bir anahtar kullanmak isterseniz üstteki alana yapıştırabilirsiniz.
        </div>
      )}

      {!state.envKeyConfigured && state.savedKeyOnServer && (
        <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
          URL ve API anahtarı sunucu oturumunda kayıtlı; sayfa yenilenince otomatik bağlanır. Yeni bir Colab tüneli açarsanız üstteki alanları güncelleyip tekrar bağlanabilirsiniz.
        </div>
      )}

      {!state.connected && !state.envKeyConfigured && !state.savedKeyOnServer && !state.autoConnecting && state.baseUrl && !state.apiKey && (
        <div className="text-[11px] text-amber-600 dark:text-amber-400">
          Colab URL adresiniz korundu. Sunucu yeniden başlatıldığı için API Key bilgisini bir kez girip bağlanın; ardından otomatik kaydedilip bağlanır.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => void handleConnect()}
          disabled={
            busy ||
            state.autoConnecting ||
            !state.baseUrl.trim() ||
            (!state.apiKey.trim() && !state.savedKeyOnServer && !state.envKeyConfigured)
          }
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white"
        >
          {busy || state.autoConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
          {state.autoConnecting ? 'Otomatik Bağlanıyor...' : state.connected ? 'Yeniden Test Et' : 'Bağlan & Test Et'}
        </button>

        {state.connected && (
          <>
            <button
              onClick={() => void colabClient.refreshStatus()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Durumu Yenile
            </button>
            <button
              onClick={() => colabClient.disconnect()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-rose-300 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
            >
              <Unplug className="w-3.5 h-3.5" />
              Bağlantıyı Kes
            </button>
          </>
        )}
      </div>

      {(state.lastFeedback || state.errorMessage) && (
        <div className="text-xs px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F172A]">
          {state.lastFeedback || state.errorMessage}
        </div>
      )}

      {/* Connected Hardware + Active Loader */}
      {state.connected && state.lastStatus && (
        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 rounded-md bg-slate-50 dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500">Donanım</div>
              <div className="font-mono font-medium truncate mt-0.5">{hw?.gpu_name || 'CPU'}</div>
            </div>
            <div className="p-2.5 rounded-md bg-slate-50 dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500">VRAM</div>
              <div className="font-mono font-medium mt-0.5">
                {hw ? `${hw.vram_used_mb} / ${hw.vram_total_mb} MB` : '—'}
              </div>
            </div>
            <div className="p-2.5 rounded-md bg-slate-50 dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500">Durum</div>
              <div className="font-mono font-medium mt-0.5">
                {state.lastStatus.status} ({state.lastStatus.progress}%)
              </div>
            </div>
            <div className="p-2.5 rounded-md bg-slate-50 dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500">Aktif Model</div>
              <div className="font-mono font-medium truncate mt-0.5">
                {state.lastStatus.active_model || 'Yok'}
              </div>
            </div>
          </div>

          {state.lastStatus.is_loading && (
            <div className="space-y-1.5 p-3 rounded-md bg-blue-500/5 border border-blue-500/20">
              <div className="flex justify-between gap-2 text-xs">
                <span className="text-slate-700 dark:text-slate-200 flex items-center gap-1.5 min-w-0">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500 shrink-0" />
                  <span className="truncate">{state.lastStatus.message}</span>
                </span>
                <span className="font-mono font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                  {state.lastStatus.progress}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(4, state.lastStatus.progress))}%` }}
                />
              </div>
            </div>
          )}

          {!state.lastStatus.is_loading && state.lastStatus.status === 'error' && state.lastStatus.error && (
            <div className="text-xs text-rose-600 dark:text-rose-400 border border-rose-500/30 bg-rose-500/5 rounded-md px-3 py-2">
              {state.lastStatus.error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="sm:col-span-2 space-y-1 text-xs">
              <span className="text-slate-500 block">Manuel Model Kimliği</span>
              <input
                type="text"
                value={state.selectedModelId}
                onChange={(e) => colabClient.setSelectedModel(e.target.value)}
                placeholder="Qwen/Qwen2.5-3B-Instruct"
                className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-transparent min-h-[38px]"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-500 block">Kuantizasyon</span>
              <select
                value={state.quantization}
                onChange={(e) => colabClient.setQuantization(e.target.value as ColabQuantOption)}
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] min-h-[38px]"
              >
                <option value="auto">Otomatik (Önerilen)</option>
                <option value="4bit">4-bit (Düşük VRAM)</option>
                <option value="8bit">8-bit</option>
                <option value="fp16">FP16 (GPU)</option>
                <option value="fp32">FP32 (CPU)</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => void handleLoadSpecific(state.selectedModelId, state.quantization)}
                disabled={busy || state.lastStatus.is_loading || !state.selectedModelId.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white"
              >
                <Play className="w-3.5 h-3.5" />
                Colab&apos;da Modeli Yükle
              </button>
              <button
                onClick={handleAutoPick}
                disabled={busy || state.lastStatus.is_loading || catalog.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-blue-400/50 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 disabled:opacity-40"
              >
                <Sparkles className="w-3.5 h-3.5" />
                En Uygun Modeli Yükle
              </button>
              {state.lastStatus.active_model && (
                <button
                  onClick={() => void handleUnload()}
                  disabled={busy || state.lastStatus.is_loading}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Colab Belleğini Boşalt
                </button>
              )}
            </div>

            <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
              <input
                type="checkbox"
                checked={state.preferForChat}
                onChange={(e) => colabClient.setPreferForChat(e.target.checked)}
                className="rounded border-slate-400"
              />
              <span>Sohbette Colab GPU modelini kullan</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
            <span className="text-slate-500">Kodlama için hızlı seçim (ücretsiz, API&apos;siz):</span>
            <button
              type="button"
              onClick={() => void handleLoadSpecific('Qwen/Qwen2.5-Coder-7B-Instruct', '4bit')}
              disabled={busy || state.lastStatus.is_loading}
              className="px-2.5 py-1 rounded border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 bg-emerald-500/5 hover:bg-emerald-500/15 disabled:opacity-40 font-medium"
            >
              Qwen2.5-Coder-7B (4-bit · En Güçlü)
            </button>
            <button
              type="button"
              onClick={() => void handleLoadSpecific('Qwen/Qwen2.5-Coder-3B-Instruct', 'fp16')}
              disabled={busy || state.lastStatus.is_loading}
              className="px-2.5 py-1 rounded border border-blue-500/40 text-blue-700 dark:text-blue-300 bg-blue-500/5 hover:bg-blue-500/15 disabled:opacity-40 font-medium"
            >
              Qwen2.5-Coder-3B (FP16 · Hızlı)
            </button>
          </div>
        </div>
      )}

      {/* Live Hugging Face -> Colab GPU Compatible Model Browser */}
      <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
              Canlı Hugging Face Colab Model Listesi
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Açık erişimli (token gerektirmeyen) Transformers modelleri — bütçe: ~{(vramBudgetMb / 1024).toFixed(1)} GB VRAM
              ({hw?.gpu_name || 'T4 15 GB varsayımı'}).
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(searchInput);
            }}
            className="flex gap-1.5"
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Model ara (ör. Qwen, Llama, Coder)..."
                className="pl-8 pr-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-transparent w-56 min-h-[34px]"
              />
            </div>
            <button
              type="submit"
              className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Ara
            </button>
          </form>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {CAT_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                colabClient.setCatalogCategory(t.id);
                if (!searchInput.trim()) setQuery('');
              }}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                state.catalogCategory === t.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {catalogError && (
          <div className="text-xs text-rose-500 border border-rose-300/40 rounded-md px-3 py-2">
            {catalogError}
          </div>
        )}

        {catalogLoading ? (
          <div className="py-6 text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Canlı Hugging Face kataloğu taranıyor...
          </div>
        ) : catalog.length === 0 ? (
          <div className="py-5 text-xs text-slate-500 text-center">
            Bu filtrede uygun açık erişimli Colab modeli bulunamadı.
          </div>
        ) : (
          <div className="max-h-96 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-100 dark:divide-slate-800/70">
            {catalog.map((m) => {
              const isThisLoading = Boolean(
                state.lastStatus?.is_loading && state.lastStatus?.loading_model === m.id,
              );
              const isActive = !isThisLoading && state.lastStatus?.active_model === m.id;
              const badgeColor =
                m.fitStatus === 'fits'
                  ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/5'
                  : m.fitStatus === 'tight'
                    ? 'text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/5'
                    : m.fitStatus === 'too_large'
                      ? 'text-rose-600 dark:text-rose-400 border-rose-500/30 bg-rose-500/5'
                      : 'text-slate-500 border-slate-400/30';

              return (
                <div
                  key={m.id}
                  className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        {m.id}
                      </span>
                      <a
                        href={m.repoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-blue-500"
                        title="Hugging Face sayfasını aç"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${badgeColor}`}>
                        {m.fitLabelTr}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono flex flex-wrap gap-x-2.5">
                      <span>{m.paramsLabel}</span>
                      {m.estimatedVram4bitMb && <span>4-bit: ~{(m.estimatedVram4bitMb / 1024).toFixed(1)} GB</span>}
                      {m.estimatedVramFp16Mb && <span>FP16: ~{(m.estimatedVramFp16Mb / 1024).toFixed(1)} GB</span>}
                      <span>↓ {fmtCount(m.downloads)}</span>
                      <span>♥ {fmtCount(m.likes)}</span>
                    </div>
                  </div>
                  <button
                    onClick={() => void handleLoadSpecific(m.id, m.recommendedQuant)}
                    disabled={busy || Boolean(state.lastStatus?.is_loading) || m.fitStatus === 'too_large' || isActive}
                    className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md shrink-0 whitespace-nowrap ${
                      isThisLoading
                        ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 border border-blue-500/30 inline-flex items-center gap-1'
                        : isActive
                          ? 'bg-emerald-600/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                          : m.fitStatus === 'too_large'
                            ? 'border border-slate-300 dark:border-slate-700 text-slate-400 cursor-not-allowed'
                            : 'bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40'
                    }`}
                  >
                    {isThisLoading ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Yükleniyor ({state.lastStatus?.progress ?? 0}%)
                      </>
                    ) : isActive ? (
                      'Yüklü'
                    ) : state.connected ? (
                      "Colab'da Yükle"
                    ) : (
                      'Seç'
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
