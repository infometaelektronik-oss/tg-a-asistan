import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  HardDrive,
  Loader2,
  Pause,
  Play,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  ComputePreference,
  DeviceCapabilities,
  ModelDownloadPlan,
  PreFlightReport,
} from '../types/tgai.ts';
import { localRuntime, type RuntimeSnapshot } from '../lib/localRuntime.ts';
import { getStoredModel } from '../lib/idbModelStore.ts';
import { formatBytes, formatEta } from '../lib/format.ts';

interface Props {
  modelId: string;
  capabilities: DeviceCapabilities | null;
  computePreference: ComputePreference;
  onClose: () => void;
  onChanged?: () => void;
  onLoadReady?: (modelId: string, task: string) => void;
}

const SIZE_TIER_TR: Record<ModelDownloadPlan['sizeTier'], string> = {
  small: 'Küçük (Hızlı)',
  medium: 'Orta',
  large: 'Büyük',
  very_large: 'Çok Büyük (Riskli)',
};

export function ModelPreFlightModal({
  modelId,
  capabilities,
  computePreference,
  onClose,
  onChanged,
  onLoadReady,
}: Props) {
  const [selectedDtype, setSelectedDtype] = useState<string>('');
  const [plan, setPlan] = useState<ModelDownloadPlan | null>(null);
  const [preflight, setPreflight] = useState<PreFlightReport | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(true);
  const [planError, setPlanError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [isDownloaded, setIsDownloaded] = useState(false);
  const [partialBytes, setPartialBytes] = useState(0);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());

  useEffect(() => localRuntime.subscribe(setSnap), []);

  const loadPlan = async (dtypeOverride?: string) => {
    setLoadingPlan(true);
    setPlanError(null);
    setActionMsg(null);
    try {
      const [{ plan: nextPlan, preflight: nextPre }, stored] = await Promise.all([
        localRuntime.fetchDownloadPlan({
          modelId,
          dtype: dtypeOverride || undefined,
          devicePreference: computePreference,
          capabilities,
        }),
        getStoredModel(modelId),
      ]);
      setPlan(nextPlan);
      setPreflight(nextPre);
      setSelectedDtype(nextPlan.selectedDtype);
      setIsDownloaded(Boolean(stored?.isComplete));
      setPartialBytes(stored && !stored.isComplete ? stored.downloadedBytes || 0 : 0);
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : 'Model indirme planı alınamadı.');
    } finally {
      setLoadingPlan(false);
    }
  };

  useEffect(() => {
    void loadPlan();
  }, [modelId]);

  const isThisDownloading = snap.downloadingModelId === modelId && snap.status === 'downloading';
  const isThisLoading = snap.activeModelId === modelId && snap.status === 'loading';
  const isThisReady = snap.activeModelId === modelId && snap.status === 'ready';

  const handleDownloadOnly = async () => {
    if (!plan || !preflight?.canDownload) return;
    setActionMsg(null);
    try {
      await localRuntime.downloadModel({
        plan,
        capabilities,
        devicePreference: computePreference,
      });
      setIsDownloaded(true);
      setPartialBytes(0);
      setActionMsg('İndirme tamamlandı. Artık güvenle "Belleğe Yükle" adımını başlatabilirsiniz.');
      onChanged?.();
    } catch (err) {
      const stored = await getStoredModel(modelId);
      setPartialBytes(stored && !stored.isComplete ? stored.downloadedBytes || 0 : 0);
      setActionMsg(err instanceof Error ? err.message : 'İndirme durduruldu.');
      onChanged?.();
    }
  };

  const handlePause = () => {
    localRuntime.pauseDownload(modelId);
    setActionMsg('İndirme duraklatıldı. İstediğiniz zaman kaldığı yerden devam edebilirsiniz.');
  };

  const handleLoadOnly = async () => {
    if (!plan || !plan.task) return;
    setActionMsg(null);
    try {
      await localRuntime.loadModel({
        modelId,
        task: plan.task,
        dtype: plan.selectedDtype,
        devicePreference: computePreference,
        estimatedPeakRamMb: plan.estimatedPeakRamMb,
        largestFileBytes: plan.largestFileBytes,
        autoDownloadIfMissing: false,
        capabilities,
      });
      setActionMsg('Model belleğe yüklendi ve kullanıma hazır.');
      onChanged?.();
      onLoadReady?.(modelId, plan.task);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Model belleğe yüklenemedi.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold">Ön Kontrol ve Güvenli İndirme</h2>
            <div className="font-mono text-xs text-slate-500 break-all mt-0.5">{modelId}</div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Kapat"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loadingPlan && (
          <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Dosya boyutları, depolama alanı ve WebGPU bellek sınırları kontrol ediliyor...
          </div>
        )}

        {planError && (
          <div className="p-3 rounded-md border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
            {planError}
          </div>
        )}

        {!loadingPlan && plan && preflight && (
          <>
            {/* Summary Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs border border-slate-200 dark:border-slate-800 rounded-md p-3.5 bg-slate-50 dark:bg-[#0F172A]">
              <div className="space-y-0.5">
                <div className="text-slate-500">Toplam Boyut</div>
                <div className="font-mono font-semibold tabular-nums">{formatBytes(plan.totalBytes)}</div>
                <div className="text-[11px] text-slate-500">{SIZE_TIER_TR[plan.sizeTier]}</div>
              </div>
              <div className="space-y-0.5">
                <div className="text-slate-500 inline-flex items-center gap-1">
                  <HardDrive className="w-3 h-3" /> Boş Depolama
                </div>
                <div className="font-mono font-semibold tabular-nums">
                  {preflight.availableStorageBytes !== null ? formatBytes(preflight.availableStorageBytes) : 'Bilinmiyor'}
                </div>
                <div className="text-[11px] text-slate-500">Gereken: ~{formatBytes(preflight.requiredBytes)}</div>
              </div>
              <div className="space-y-0.5">
                <div className="text-slate-500 inline-flex items-center gap-1">
                  <Cpu className="w-3 h-3" /> Tahmini Bellek
                </div>
                <div className="font-mono font-semibold tabular-nums">~{plan.estimatedPeakRamMb} MB</div>
                <div className="text-[11px] text-slate-500">
                  {capabilities?.deviceMemoryGb ? `Cihaz: ${capabilities.deviceMemoryGb} GB` : 'RAM bilinmiyor'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="text-slate-500">WebGPU Sınırı</div>
                <div className="font-mono font-semibold tabular-nums">
                  {capabilities?.maxBufferSizeBytes ? formatBytes(capabilities.maxBufferSizeBytes) : capabilities?.hasWebGPU ? 'Standart' : 'WASM'}
                </div>
                <div className="text-[11px] text-slate-500">
                  En büyük: {formatBytes(plan.largestFileBytes)}
                </div>
              </div>
            </div>

            {/* Quantization Variant Selector */}
            {plan.availableDtypes.length > 1 && (
              <label className="block text-xs space-y-1">
                <span className="text-slate-500 block">Kuantizasyon / Ağırlık Biçimi</span>
                <select
                  value={selectedDtype}
                  disabled={isThisDownloading || isThisLoading}
                  onChange={(e) => void loadPlan(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                >
                  {plan.availableDtypes.map((d) => (
                    <option key={d.dtype} value={d.dtype}>
                      {d.dtype.toUpperCase()} — {formatBytes(d.weightBytes)} ({d.files.length} dosya)
                    </option>
                  ))}
                </select>
              </label>
            )}

            {/* Blockers */}
            {preflight.blockers.length > 0 && (
              <div className="p-3 rounded-md border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 space-y-1 text-xs text-rose-700 dark:text-rose-300">
                {preflight.blockers.map((b, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{b}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Warnings */}
            {preflight.warnings.length > 0 && (
              <div className="p-3 rounded-md border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 space-y-1 text-xs text-amber-800 dark:text-amber-300">
                {preflight.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Live Progress Bar */}
            {(isThisDownloading || isThisLoading) && (
              <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between font-medium">
                  <span>
                    {isThisDownloading ? 'Aşama 1/2: Akışlı İndirme (4 MB parçalar)' : 'Aşama 2/2: Belleğe Yükleme'}
                  </span>
                  <span className="font-mono tabular-nums">
                    %{Math.round(snap.progress?.progress || 0)}
                  </span>
                </div>
                <div className="h-2 w-full bg-slate-200 dark:bg-slate-800 rounded overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${isThisLoading ? 'bg-cyan-500' : 'bg-blue-600'}`}
                    style={{ width: `${Math.min(100, Math.max(4, Math.round(snap.progress?.progress || 0)))}%` }}
                  />
                </div>
                <div className="flex flex-wrap justify-between gap-2 text-[11px] font-mono text-slate-500">
                  <span className="truncate max-w-[300px]">{snap.progress?.file || 'Hazırlanıyor...'}</span>
                  <span className="tabular-nums">
                    {snap.progress?.loaded !== undefined && snap.progress?.total
                      ? `${formatBytes(snap.progress.loaded)} / ${formatBytes(snap.progress.total)}`
                      : ''}
                    {snap.progress?.speedBytesPerSec ? ` · ${formatBytes(snap.progress.speedBytesPerSec)}/sn` : ''}
                    {snap.progress?.etaSeconds ? ` · Kalan: ${formatEta(snap.progress.etaSeconds)}` : ''}
                  </span>
                </div>
              </div>
            )}

            {actionMsg && (
              <div className="p-3 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0F172A] text-xs">
                {actionMsg}
              </div>
            )}

            {/* Two-Stage Action Controls */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isThisDownloading ? (
                <button
                  onClick={handlePause}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-amber-600 hover:bg-amber-700 text-white"
                >
                  <Pause className="w-4 h-4" />
                  İndirmeyi Duraklat
                </button>
              ) : (
                !isDownloaded && (
                  <button
                    disabled={!preflight.canDownload || isThisLoading}
                    onClick={() => void handleDownloadOnly()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white"
                  >
                    <Download className="w-4 h-4" />
                    {partialBytes > 0
                      ? `Devam Et (${formatBytes(partialBytes)} indi)`
                      : `Aşama 1: İndir (${formatBytes(plan.totalBytes)})`}
                  </button>
                )
              )}

              {isDownloaded && !isThisReady && (
                <button
                  disabled={isThisLoading}
                  onClick={() => void handleLoadOnly()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white"
                >
                  {isThisLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                  Aşama 2: Belleğe Yükle
                </button>
              )}

              {isThisReady && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  Bellekte kullanıma hazır
                </span>
              )}

              <button
                onClick={onClose}
                className="px-3.5 py-2 text-sm font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 ml-auto"
              >
                Kapat
              </button>
            </div>

            {/* File List Preview */}
            <details className="text-xs border-t border-slate-200 dark:border-slate-800 pt-3">
              <summary className="cursor-pointer text-slate-600 dark:text-slate-400 font-medium">
                İndirilecek dosyalar ({plan.files.length} dosya · büyük ağırlıklar sıralı indirilir)
              </summary>
              <div className="mt-2 border border-slate-200 dark:border-slate-800 rounded overflow-hidden max-h-48 overflow-y-auto">
                <table className="w-full text-left font-mono text-[11px]">
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {plan.files.map((f) => (
                      <tr key={f.path}>
                        <td className="px-3 py-1.5 break-all">{f.path}</td>
                        <td className="px-3 py-1.5 text-slate-500 whitespace-nowrap">
                          {f.large ? 'Sıralı' : 'Küçük'}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">
                          {formatBytes(f.size)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
