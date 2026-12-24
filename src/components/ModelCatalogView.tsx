import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Heart,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type {
  ComputePreference,
  DeviceCapabilities,
  FavoriteModelDoc,
  HFModelSummary,
  TaskCategory,
} from '../types/tgai.ts';
import {
  BROWSER_TASK_LABEL_TR,
  formatBytes,
  formatCount,
  formatDateTr,
  TASK_CATEGORIES,
} from '../lib/format.ts';
import { fetchCatalogModels } from '../lib/hfCatalog.ts';
import { localRuntime } from '../lib/localRuntime.ts';
import { ModelPreFlightModal } from './ModelPreFlightModal.tsx';

interface Props {
  favorites: FavoriteModelDoc[];
  capabilities: DeviceCapabilities | null;
  computePreference: ComputePreference;
  onToggleFavorite: (model: HFModelSummary) => Promise<void>;
  onUseModelInChat: (modelId: string) => void;
  onOpenInTool: (modelId: string, browserTask: string) => void;
}

type ModelDetail = HFModelSummary & { readmeExcerpt?: string };

export function ModelCatalogView({
  favorites,
  capabilities,
  computePreference,
  onToggleFavorite,
  onUseModelInChat,
  onOpenInTool,
}: Props) {
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [category, setCategory] = useState<TaskCategory>('all');
  const [format, setFormat] = useState('all');
  const [license, setLicense] = useState('all');
  const [browserOnly, setBrowserOnly] = useState(false);
  const [sort, setSort] = useState<'downloads' | 'likes' | 'lastModified' | 'trendingScore' | 'createdAt'>('downloads');
  const [page, setPage] = useState(0);
  const pageSize = 18;

  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());

  const [selectedDetail, setSelectedDetail] = useState<ModelDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [preflightModelId, setPreflightModelId] = useState<string | null>(null);

  const favSet = new Set(favorites.map((f) => f.modelId));

  const refreshCachedSet = useCallback(() => {
    setCachedIds(
      new Set(
        localRuntime
          .getCachedIndex()
          .filter((m) => m.isComplete !== false)
          .map((m) => m.modelId),
      ),
    );
  }, []);

  useEffect(() => {
    refreshCachedSet();
    void localRuntime.syncCacheSizes().then(refreshCachedSet);
  }, [refreshCachedSet]);

  const fetchModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchCatalogModels({
        search: appliedSearch,
        category,
        format,
        license,
        browserOnly,
        sort,
        limit: pageSize,
        offset: page * pageSize,
      });
      setModels(data.models || []);
      setHasMore(Boolean(data.hasMore));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Katalog yüklenemedi.');
      setModels([]);
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, category, format, license, browserOnly, sort, page]);

  useEffect(() => {
    void fetchModels();
  }, [fetchModels]);

  const openDetail = async (model: HFModelSummary) => {
    setSelectedDetail(model);
    setActionMsg(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/hf/detail?id=${encodeURIComponent(model.id)}`);
      const data = await res.json();
      if (res.ok && data.model) {
        setSelectedDetail(data.model);
      }
    } catch {
      // Keep summary data visible
    } finally {
      setDetailLoading(false);
    }
  };

  const handleOpenPreflight = (model: HFModelSummary) => {
    if (!model.compatibility.browserRunnable || !model.compatibility.browserTask) {
      setActionMsg(model.compatibility.browserReasonTr);
      return;
    }
    setPreflightModelId(model.id);
  };

  const compatTextClass = (model: HFModelSummary) => {
    if (cachedIds.has(model.id)) return 'text-emerald-600 dark:text-emerald-400';
    if (model.compatibility.browserRunnable) return 'text-emerald-600 dark:text-emerald-400';
    if (model.compatibility.level === 'gpu_required') return 'text-rose-600 dark:text-rose-400';
    return 'text-amber-600 dark:text-amber-400';
  };

  const openModelAction = (model: HFModelSummary) => {
    const task = model.compatibility.browserTask;
    if (task === 'text-generation') {
      onUseModelInChat(model.id);
      setSelectedDetail(null);
    } else if (task) {
      onOpenInTool(model.id, task);
      setSelectedDetail(null);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-5 tg-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Hugging Face Model Kataloğu
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Canlı herkese açık katalog taraması. Tarayıcıda çalışabilen ONNX / Transformers.js modelleri ve sansürsüz model kartı değerlendirmeleri.
          </p>
        </div>
        <button
          onClick={() => void fetchModels()}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap min-h-[40px]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Kataloğu Yenile
        </button>
      </div>

      {/* Search & Filters */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(0);
            setAppliedSearch(search);
          }}
          className="md:col-span-5 flex gap-2"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Model adı, mimari veya etiket ara..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[42px]"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap min-h-[42px]"
          >
            Ara
          </button>
        </form>

        <select
          value={format}
          onChange={(e) => {
            setFormat(e.target.value);
            setPage(0);
          }}
          className="md:col-span-2 px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[42px]"
        >
          <option value="all">Tüm Formatlar</option>
          <option value="onnx">ONNX (Tarayıcı)</option>
          <option value="gguf">GGUF</option>
          <option value="safetensors">Safetensors</option>
        </select>

        <select
          value={license}
          onChange={(e) => {
            setLicense(e.target.value);
            setPage(0);
          }}
          className="md:col-span-2 px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[42px]"
        >
          <option value="all">Tüm Lisanslar</option>
          <option value="apache-2.0">Apache 2.0</option>
          <option value="mit">MIT</option>
          <option value="llama3">Llama 3</option>
          <option value="cc-by-4.0">CC-BY 4.0</option>
        </select>

        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as typeof sort);
            setPage(0);
          }}
          className="md:col-span-3 px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[42px]"
        >
          <option value="downloads">En Çok İndirilen</option>
          <option value="likes">En Çok Beğenilen</option>
          <option value="createdAt">Yeni Yayımlananlar</option>
          <option value="lastModified">En Güncel</option>
          <option value="trendingScore">Trend</option>
        </select>

        <label className="md:col-span-12 inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={browserOnly}
            onChange={(e) => {
              setBrowserOnly(e.target.checked);
              setPage(0);
            }}
          />
          <span>Yalnızca tarayıcıda ücretsiz ve yerel çalıştırılabilen (Transformers.js / ONNX) modelleri göster</span>
        </label>
      </div>

      {/* All 19 Categories + Uncensored Sub-categories */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-2">
        {TASK_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            onClick={() => {
              setCategory(cat.id);
              setPage(0);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors min-h-[34px] ${
              category === cat.id
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 rounded-md p-4 flex items-start gap-3 text-sm text-rose-700 dark:text-rose-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>{error}</div>
        </div>
      )}

      {/* Results Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left min-w-[840px]">
            <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F172A] text-xs font-medium text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">Model</th>
                <th className="px-4 py-3">Görev & Biçim</th>
                <th className="px-4 py-3">Çalıştırılabilirlik</th>
                <th className="px-4 py-3 text-right">İndirme</th>
                <th className="px-4 py-3 text-right">Beğeni</th>
                <th className="px-4 py-3 text-right">İşlem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {loading &&
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="px-4 py-3.5" colSpan={6}>
                      <div className="h-4 bg-slate-200 dark:bg-slate-800 rounded w-full" />
                    </td>
                  </tr>
                ))}

              {!loading && models.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                    Arama ölçütlerine uygun model bulunamadı.
                  </td>
                </tr>
              )}

              {!loading &&
                models.map((model) => {
                  const isFav = favSet.has(model.id);
                  const isCached = cachedIds.has(model.id);
                  return (
                    <tr
                      key={model.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                      onClick={() => void openDetail(model)}
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100 break-all">
                          {model.id}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span>{model.author}</span>
                          <span aria-hidden="true">·</span>
                          <span>{model.license}</span>
                          {model.lastModified && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">{formatDateTr(model.lastModified)}</span>
                            </>
                          )}
                          {model.compatibility.uncensoredAssessment && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-600 dark:text-amber-400">
                                {model.compatibility.uncensoredAssessment.categoryTr}
                                {model.compatibility.uncensoredAssessment.verifiedFromCard ? ' (Kart onaylı)' : ' (Etiket iddiası)'}
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-xs">
                        <div className="text-slate-800 dark:text-slate-200 font-medium">
                          {model.compatibility.browserTask
                            ? BROWSER_TASK_LABEL_TR[model.compatibility.browserTask] || model.pipelineTag
                            : model.pipelineTag}
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          {model.compatibility.formats.length > 0
                            ? model.compatibility.formats.join(' / ')
                            : 'Biçim ayrıntıda'}
                          {model.compatibility.parameterCountLabel && ` · ${model.compatibility.parameterCountLabel}`}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-xs">
                        <div className={`font-medium ${compatTextClass(model)}`}>
                          {isCached ? 'Önbellekte Hazır' : model.compatibility.labelTr}
                        </div>
                        <div className="text-slate-500 mt-0.5 line-clamp-1 max-w-[280px]">
                          {model.compatibility.browserRunnable
                            ? `${model.compatibility.recommendedDtype.toUpperCase()}${model.compatibility.estimatedRamGb ? ` · ~${model.compatibility.estimatedRamGb} GB RAM` : ''}`
                            : model.compatibility.browserReasonTr}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                        {formatCount(model.downloads)}
                      </td>
                      <td className="px-4 py-3 align-top text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                        {formatCount(model.likes)}
                      </td>
                      <td className="px-4 py-3 align-top text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => void onToggleFavorite(model)}
                            title={isFav ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                            className={`p-2 rounded-md transition-colors ${
                              isFav
                                ? 'text-rose-500 hover:bg-rose-500/10'
                                : 'text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-700/60'
                            }`}
                          >
                            <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                          </button>
                          <a
                            href={model.repoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Hugging Face deposunu aç"
                            className="p-2 rounded-md text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors"
                          >
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
          <span className="tabular-nums">Sayfa {page + 1} · {models.length} sonuç</span>
          <div className="flex items-center gap-2">
            <button
              disabled={page === 0 || loading}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Önceki
            </button>
            <button
              disabled={!hasMore || loading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
            >
              Sonraki
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Detail Modal */}
      {selectedDetail && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setSelectedDetail(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[88vh] overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 p-5 sm:p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-mono text-lg font-semibold break-all">{selectedDetail.id}</h2>
                <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                  <span>{selectedDetail.pipelineTag}</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedDetail.license}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatCount(selectedDetail.downloads)} indirme</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatCount(selectedDetail.likes)} beğeni</span>
                </div>
              </div>
              <button
                onClick={() => setSelectedDetail(null)}
                className="p-2 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-4 border-y border-slate-200 dark:border-slate-800 text-sm">
              <div className="space-y-1.5">
                <div className="text-xs text-slate-500">Tarayıcı Çalıştırılabilirlik Değerlendirmesi</div>
                <div className={`font-semibold ${compatTextClass(selectedDetail)}`}>
                  {cachedIds.has(selectedDetail.id) ? 'Tarayıcı Önbelleğinde Hazır' : selectedDetail.compatibility.labelTr}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {selectedDetail.compatibility.browserReasonTr}
                </p>
                {selectedDetail.compatibility.uncensoredAssessment && (
                  <p className="text-xs text-amber-700 dark:text-amber-400 pt-1">
                    <strong>{selectedDetail.compatibility.uncensoredAssessment.categoryTr}:</strong>{' '}
                    {selectedDetail.compatibility.uncensoredAssessment.noteTr}
                  </p>
                )}
              </div>
              <div className="space-y-1.5 text-xs">
                <div>
                  <span className="text-slate-500">Mimari: </span>
                  <span className="font-mono">{selectedDetail.compatibility.architecture || 'Belirtilmemiş'}</span>
                </div>
                <div>
                  <span className="text-slate-500">Gerçek Görev: </span>
                  <span className="font-medium">
                    {selectedDetail.compatibility.browserTask
                      ? BROWSER_TASK_LABEL_TR[selectedDetail.compatibility.browserTask] || selectedDetail.pipelineTag
                      : selectedDetail.pipelineTag}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Tahmini Bellek: </span>
                  <span className="font-mono tabular-nums">
                    {selectedDetail.compatibility.estimatedRamGb
                      ? `~${selectedDetail.compatibility.estimatedRamGb} GB RAM`
                      : 'Hesaplanamadı'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Toplam Depo Boyutu: </span>
                  <span className="font-mono tabular-nums">
                    {selectedDetail.totalSizeBytes ? formatBytes(selectedDetail.totalSizeBytes) : 'Yükleniyor...'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedDetail.compatibility.browserRunnable && selectedDetail.compatibility.browserTask && (
                <>
                  <button
                    onClick={() => openModelAction(selectedDetail)}
                    className="px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
                  >
                    {selectedDetail.compatibility.browserTask === 'text-generation'
                      ? 'Sohbette Kullan'
                      : 'Uygun Araçta Aç'}
                  </button>
                  <button
                    onClick={() => handleOpenPreflight(selectedDetail)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Download className="w-4 h-4" />
                    {cachedIds.has(selectedDetail.id) ? 'İndirildi (Yönet)' : 'Ön Kontrol & İndir'}
                  </button>
                </>
              )}
              <button
                onClick={() => void onToggleFavorite(selectedDetail)}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Heart className={`w-4 h-4 ${favSet.has(selectedDetail.id) ? 'fill-rose-500 text-rose-500' : ''}`} />
                {favSet.has(selectedDetail.id) ? 'Favorilerde' : 'Favorile'}
              </button>
              <a
                href={selectedDetail.repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ExternalLink className="w-4 h-4" />
                Model Kartı
              </a>
            </div>

            {actionMsg && (
              <div className="text-xs px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
                {actionMsg}
              </div>
            )}

            {/* Repository Files */}
            <div>
              <h3 className="font-display text-sm font-semibold mb-2">Depo Dosyaları</h3>
              {detailLoading ? (
                <div className="flex items-center gap-2 text-xs text-slate-500 py-4">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Dosya listesi alınıyor...
                </div>
              ) : !selectedDetail.files || selectedDetail.files.length === 0 ? (
                <p className="text-xs text-slate-500">Dosya listesi alınamadı.</p>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden max-h-56 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-[#0F172A] border-b border-slate-200 dark:border-slate-800 text-slate-500 sticky top-0">
                      <tr>
                        <th className="px-3 py-2">Dosya</th>
                        <th className="px-3 py-2">Format</th>
                        <th className="px-3 py-2 text-right">Boyut</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {selectedDetail.files.map((f) => (
                        <tr key={f.rfilename}>
                          <td className="px-3 py-2 font-mono break-all">{f.rfilename}</td>
                          <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{f.format}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatBytes(f.size)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {selectedDetail.readmeExcerpt && (
              <div>
                <h3 className="font-display text-sm font-semibold mb-1.5">Model Kartı Özeti</h3>
                <pre className="text-xs font-mono whitespace-pre-wrap break-words bg-slate-50 dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 rounded p-3 max-h-48 overflow-y-auto text-slate-700 dark:text-slate-300">
                  {selectedDetail.readmeExcerpt}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {preflightModelId && (
        <ModelPreFlightModal
          modelId={preflightModelId}
          capabilities={capabilities}
          computePreference={computePreference}
          onClose={() => setPreflightModelId(null)}
          onChanged={refreshCachedSet}
          onLoadReady={(id, task) => {
            if (task === 'text-generation') {
              onUseModelInChat(id);
            } else {
              onOpenInTool(id, task);
            }
            setPreflightModelId(null);
            setSelectedDetail(null);
          }}
        />
      )}
    </div>
  );
}
