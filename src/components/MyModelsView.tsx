import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  BrowserTask,
  CachedModelRecord,
  ComputePreference,
  DeviceCapabilities,
  HFModelSummary,
  LocalModelStatus,
} from '../types/tgai.ts';
import { fetchBrowserRunnableModels } from '../lib/hfCatalog.ts';
import { localRuntime, type RuntimeSnapshot } from '../lib/localRuntime.ts';
import { colabClient, type ColabState } from '../lib/colabClient.ts';
import {
  BROWSER_TASK_LABEL_TR,
  formatBytes,
  formatDateTimeTr,
  localStatusColorClass,
  localStatusLabelTr,
} from '../lib/format.ts';
import { ExecutionStatusStrip } from './ExecutionStatusStrip.tsx';
import { ModelPreFlightModal } from './ModelPreFlightModal.tsx';

interface Props {
  capabilities: DeviceCapabilities | null;
  computePreference: ComputePreference;
  onUseModelInChat: (modelId: string) => void;
  onGoToCatalog: () => void;
}

export function MyModelsView({
  capabilities,
  computePreference,
  onUseModelInChat,
  onGoToCatalog,
}: Props) {
  const [cached, setCached] = useState<CachedModelRecord[]>([]);
  const [discoverList, setDiscoverList] = useState<HFModelSummary[]>([]);
  const [search, setSearch] = useState('');
  const [taskFilter, setTaskFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [preflightModelId, setPreflightModelId] = useState<string | null>(null);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());
  const [colabState, setColabState] = useState<ColabState>(colabClient.getState());

  useEffect(() => localRuntime.subscribe(setSnap), []);
  useEffect(() => {
    const unsub = colabClient.subscribe(setColabState);
    if (colabClient.getState().connected) {
      void colabClient.refreshStatus();
    }
    return unsub;
  }, []);

  const refreshCache = useCallback(async () => {
    const list = await localRuntime.syncCacheSizes();
    setCached(list);
  }, []);

  const loadRunnable = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchBrowserRunnableModels({
        task: taskFilter,
        search: search.trim() || undefined,
        limit: 24,
      });
      setDiscoverList(list);
    } finally {
      setLoading(false);
    }
  }, [taskFilter, search]);

  useEffect(() => {
    void refreshCache();
    void loadRunnable();
  }, [refreshCache, loadRunnable]);

  const totalCachedBytes = cached.reduce((acc, m) => acc + (m.downloadedBytes ?? m.sizeBytes), 0);

  const getModelStatus = (modelId: string, runnable: boolean): LocalModelStatus => {
    if (snap.downloadingModelId === modelId && snap.status === 'downloading') return 'downloading';
    if (snap.activeModelId === modelId && (snap.status === 'loading' || snap.status === 'ready' || snap.status === 'running' || snap.status === 'oom' || snap.status === 'error')) {
      return snap.status;
    }
    const rec = cached.find((m) => m.modelId === modelId);
    if (rec) {
      return rec.isComplete === false ? 'paused' : 'downloaded';
    }
    return runnable ? 'not_downloaded' : 'unsupported';
  };

  // Stage 2 ONLY: load an already-downloaded model into RAM/WebGPU
  const handleLoadIntoMemory = async (rec: CachedModelRecord) => {
    setMsg(null);
    try {
      await localRuntime.loadModel({
        modelId: rec.modelId,
        task: rec.task as BrowserTask,
        dtype: rec.dtype,
        devicePreference: computePreference,
        autoDownloadIfMissing: false,
        capabilities,
      });
      setMsg(`"${rec.modelId}" belleğe yüklendi ve çalıştırmaya hazır.`);
      await refreshCache();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Model belleğe yüklenemedi.');
    }
  };

  const handleDelete = async (modelId: string) => {
    setMsg(null);
    await localRuntime.deleteCachedModel(modelId);
    await refreshCache();
    setMsg(`"${modelId}" yerel depolamadan ve önbellekten silindi.`);
  };

  const handleUnload = () => {
    localRuntime.unload();
    setMsg('Aktif model bellekten boşaltıldı (yerel dosyalarda saklanmaya devam eder).');
  };

  const availableStorage =
    capabilities?.storageQuotaBytes != null && capabilities?.storageUsageBytes != null
      ? Math.max(0, capabilities.storageQuotaBytes - capabilities.storageUsageBytes)
      : null;

  const colabHw = colabState.lastStatus?.hardware;
  const colabGpuName = colabHw?.gpu_name || colabState.lastStatus?.device || 'GPU';
  const colabActiveModel = colabState.connected ? colabState.lastStatus?.active_model || null : null;
  const colabLoadingModel = colabState.connected && colabState.lastStatus?.is_loading
    ? colabState.lastStatus.loading_model || colabState.selectedModelId
    : null;

  return (
    <div className="flex flex-col min-h-[calc(100vh-56px)]">
      <ExecutionStatusStrip
        activeModelId={colabActiveModel || snap.downloadingModelId || snap.activeModelId}
        supportedTask={colabActiveModel ? 'text-generation' : snap.activeTask}
        status={colabActiveModel ? (colabLoadingModel ? 'loading' : 'ready') : snap.status}
        device={colabActiveModel ? null : snap.device}
        runtimeLabelOverride={colabActiveModel ? `Colab GPU (${colabGpuName})` : null}
        capabilities={capabilities}
        progress={snap.progress}
        lastResult={msg || snap.errorMessage || (colabActiveModel ? `Colab GPU'da hazır (${(colabState.lastStatus?.quantization || 'GPU').toUpperCase()})` : null)}
        onPauseDownload={
          snap.downloadingModelId
            ? () => {
                localRuntime.pauseDownload(snap.downloadingModelId!);
                void refreshCache();
              }
            : undefined
        }
      />

      <div className="p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-6 tg-fade-in">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Model Yönetimi</h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              İndirme ve belleğe yükleme iki ayrı güvenli aşamadır. Büyük modeller 4 MB parçalar halinde akışlı indirilir ve yarıda kesilse de kaldığı yerden devam eder.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {snap.activeModelId && (snap.status === 'ready' || snap.status === 'running') && (
              <button
                onClick={handleUnload}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <XCircle className="w-3.5 h-3.5" />
                Bellekten Boşalt
              </button>
            )}
            <button
              onClick={onGoToCatalog}
              className="px-3.5 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
            >
              Tam Katalog
            </button>
          </div>
        </div>

        {/* Storage & Device Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 text-xs">
          <div className="p-4 space-y-1">
            <div className="text-slate-500">Yerel Depolamadaki Modeller</div>
            <div className="font-mono text-2xl font-semibold tabular-nums">
              {cached.filter((c) => c.isComplete !== false).length}
            </div>
            <div className="text-slate-500">
              {cached.some((c) => c.isComplete === false)
                ? `${cached.filter((c) => c.isComplete === false).length} yarım indirme (devam edilebilir)`
                : 'Çevrimdışı kullanılabilir'}
            </div>
          </div>
          <div className="p-4 space-y-1">
            <div className="text-slate-500">Kullanılan Model Alanı</div>
            <div className="font-mono text-2xl font-semibold tabular-nums">{formatBytes(totalCachedBytes)}</div>
            <div className="text-slate-500">
              {availableStorage !== null
                ? `Boş alan: ~${formatBytes(availableStorage)}`
                : 'IndexedDB parçalı depolama'}
            </div>
          </div>
          <div className="p-4 space-y-1">
            <div className="text-slate-500">Donanım ve WebGPU Sınırı</div>
            <div className="font-display text-lg font-semibold">
              {capabilities?.hasWebGPU ? 'WebGPU + WASM' : 'WASM (CPU)'}
            </div>
            <div className="text-slate-500 truncate">
              {capabilities?.maxBufferSizeBytes
                ? `Tampon: ${formatBytes(capabilities.maxBufferSizeBytes)}`
                : capabilities?.gpuName || 'Tarayıcı içi yerel'}
              {capabilities?.deviceMemoryGb ? ` · ${capabilities.deviceMemoryGb} GB RAM` : ''}
            </div>
          </div>
        </div>

        {/* Connected Google Colab GPU Active / Loading Model */}
        {colabState.connected && (
          <section className="border border-emerald-500/30 rounded-lg bg-emerald-500/5 overflow-hidden">
            <div className="px-4 py-3 border-b border-emerald-500/20 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="font-display text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                  Google Colab GPU Modeli ({colabGpuName})
                </h2>
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                  VRAM: {colabHw ? `${colabHw.vram_used_mb} / ${colabHw.vram_total_mb} MB` : '—'}
                  {colabHw?.ram_available_mb ? ` · Boş RAM: ${colabHw.ram_available_mb} MB` : ''}
                </div>
              </div>
              <button
                onClick={() => void colabClient.refreshStatus()}
                className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Durumu Yenile
              </button>
            </div>
            <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="space-y-1 min-w-0">
                {colabLoadingModel ? (
                  <>
                    <div className="font-mono font-medium flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500 shrink-0" />
                      <span className="truncate">{colabLoadingModel} yükleniyor... ({colabState.lastStatus?.progress ?? 0}%)</span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">{colabState.lastStatus?.message}</div>
                  </>
                ) : colabActiveModel ? (
                  <>
                    <div className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 break-all">
                      {colabActiveModel}
                    </div>
                    <div className="text-emerald-700 dark:text-emerald-400 font-medium">
                      Colab GPU üzerinde yüklü ve sohbette kullanıma hazır · Mod: {(colabState.lastStatus?.quantization || 'GPU').toUpperCase()}
                    </div>
                  </>
                ) : (
                  <div className="text-slate-600 dark:text-slate-400">
                    Colab GPU bağlı ancak henüz bir model yüklü değil. Ayarlar &rarr; Google Colab GPU bölümünden model yükleyebilirsiniz.
                  </div>
                )}
              </div>
              {colabActiveModel && !colabLoadingModel && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    onClick={() => {
                      colabClient.setPreferForChat(true);
                      onUseModelInChat(colabActiveModel);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Sohbette Kullan
                  </button>
                  <button
                    onClick={() => {
                      void colabClient.unloadModel().catch((err) => {
                        setMsg(err instanceof Error ? err.message : 'Colab belleği boşaltılamadı.');
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Bellekten Boşalt
                  </button>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Downloaded / Partial Models Section */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold">İndirilen ve Yarım Kalan Modeller (IndexedDB)</h2>
            <button
              onClick={() => void refreshCache()}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Yenile
            </button>
          </div>
          {cached.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">
              Henüz yerel depolamaya indirilen model yok. Aşağıdaki listeden bir model seçtiğinizde boyut, depolama ve bellek ön kontrolü açılır.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left min-w-[700px]">
                <thead className="bg-slate-50 dark:bg-[#0F172A] border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Model</th>
                    <th className="px-4 py-2.5">Görev &amp; Biçim</th>
                    <th className="px-4 py-2.5">Durum</th>
                    <th className="px-4 py-2.5 text-right">Boyut</th>
                    <th className="px-4 py-2.5">Son Kullanım</th>
                    <th className="px-4 py-2.5 text-right">İşlem</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {cached.map((m) => {
                    const st = getModelStatus(m.modelId, true);
                    const isPartial = m.isComplete === false;
                    const isDownloadingThis = snap.downloadingModelId === m.modelId && snap.status === 'downloading';
                    const pct =
                      isPartial && m.totalBytes && m.totalBytes > 0
                        ? Math.round(((m.downloadedBytes || 0) / m.totalBytes) * 100)
                        : null;
                    return (
                      <tr key={m.modelId}>
                        <td className="px-4 py-3 font-mono font-medium break-all">{m.modelId}</td>
                        <td className="px-4 py-3 text-slate-500">
                          {BROWSER_TASK_LABEL_TR[m.task] || m.task}
                          <span className="ml-1.5 font-mono text-[11px]">({(m.dtype || 'onnx').toUpperCase()})</span>
                        </td>
                        <td className={`px-4 py-3 font-medium ${localStatusColorClass(st)}`}>
                          {localStatusLabelTr(st)}
                          {pct !== null ? ` (%${pct})` : ''}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          {isPartial && m.totalBytes
                            ? `${formatBytes(m.downloadedBytes || 0)} / ${formatBytes(m.totalBytes)}`
                            : formatBytes(m.downloadedBytes ?? m.sizeBytes)}
                        </td>
                        <td className="px-4 py-3 text-slate-500 tabular-nums">{formatDateTimeTr(m.lastUsedAt)}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {isDownloadingThis ? (
                              <button
                                onClick={() => {
                                  localRuntime.pauseDownload(m.modelId);
                                  void refreshCache();
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white"
                              >
                                <Pause className="w-3 h-3" />
                                Duraklat
                              </button>
                            ) : isPartial ? (
                              <button
                                onClick={() => setPreflightModelId(m.modelId)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white"
                              >
                                <Download className="w-3 h-3" />
                                Devam Et
                              </button>
                            ) : (
                              <>
                                {m.task === 'text-generation' && (
                                  <button
                                    onClick={() => onUseModelInChat(m.modelId)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white"
                                  >
                                    <Play className="w-3 h-3" />
                                    Sohbet
                                  </button>
                                )}
                                <button
                                  disabled={snap.status === 'loading' && snap.activeModelId === m.modelId}
                                  onClick={() => void handleLoadIntoMemory(m)}
                                  className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  {snap.activeModelId === m.modelId && snap.status === 'ready'
                                    ? 'Yüklü'
                                    : 'Belleğe Yükle'}
                                </button>
                              </>
                            )}
                            <button
                              onClick={() => void handleDelete(m.modelId)}
                              className="p-1.5 rounded text-rose-500 hover:bg-rose-500/10"
                              title="Depolamadan sil"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Discover & Inspect Runnable ONNX Models */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold">Tarayıcıda Çalıştırılabilir Modeller (Canlı Keşif)</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Model ara..."
                  className="pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-transparent"
                />
              </div>
              <select
                value={taskFilter}
                onChange={(e) => setTaskFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]"
              >
                <option value="all">Tüm Görevler</option>
                <option value="text-generation">Sohbet / Metin Üretimi</option>
                <option value="feature-extraction">Embedding</option>
                <option value="summarization">Özetleme</option>
                <option value="translation">Çeviri</option>
                <option value="text-classification">Sınıflandırma</option>
                <option value="object-detection">Nesne Algılama</option>
                <option value="automatic-speech-recognition">Ses Tanıma (STT)</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left min-w-[680px]">
              <thead className="bg-slate-50 dark:bg-[#0F172A] border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Model</th>
                  <th className="px-4 py-2.5">Görev</th>
                  <th className="px-4 py-2.5">Durum</th>
                  <th className="px-4 py-2.5">Tahmini Bellek</th>
                  <th className="px-4 py-2.5 text-right">İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {loading && (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                      Hugging Face üzerinden ONNX modelleri taranıyor...
                    </td>
                  </tr>
                )}
                {!loading &&
                  discoverList.map((m) => {
                    const st = getModelStatus(m.id, m.compatibility.browserRunnable);
                    const bTask = m.compatibility.browserTask;
                    const rec = cached.find((c) => c.modelId === m.id);
                    return (
                      <tr key={m.id}>
                        <td className="px-4 py-3">
                          <div className="font-mono font-medium break-all">{m.id}</div>
                          <div className="text-slate-500 mt-0.5">
                            {m.license} · {m.compatibility.recommendedDtype.toUpperCase()}
                            {m.compatibility.uncensoredAssessment && ` · ${m.compatibility.uncensoredAssessment.categoryTr}`}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {bTask ? BROWSER_TASK_LABEL_TR[bTask] || bTask : m.pipelineTag}
                        </td>
                        <td className={`px-4 py-3 font-medium ${localStatusColorClass(st)}`}>
                          {localStatusLabelTr(st)}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-500">
                          {m.compatibility.estimatedRamGb ? `~${m.compatibility.estimatedRamGb} GB RAM` : '—'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {bTask === 'text-generation' && rec?.isComplete && (
                              <button
                                onClick={() => onUseModelInChat(m.id)}
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                Sohbet
                              </button>
                            )}
                            {bTask && (
                              <button
                                onClick={() => setPreflightModelId(m.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white"
                              >
                                <Download className="w-3 h-3" />
                                {rec?.isComplete ? 'Yönet' : rec ? 'Devam Et' : 'İncele & İndir'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {preflightModelId && (
        <ModelPreFlightModal
          modelId={preflightModelId}
          capabilities={capabilities}
          computePreference={computePreference}
          onClose={() => setPreflightModelId(null)}
          onChanged={() => void refreshCache()}
        />
      )}
    </div>
  );
}
