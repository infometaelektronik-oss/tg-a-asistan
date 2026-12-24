import { AlertCircle, CheckCircle2, Cpu, Download, Loader2, Pause, WifiOff } from 'lucide-react';
import type { DeviceCapabilities, LocalModelStatus } from '../types/tgai.ts';
import type { RuntimeProgress } from '../lib/localRuntime.ts';
import {
  BROWSER_TASK_LABEL_TR,
  formatBytes,
  formatEta,
  localStatusColorClass,
  localStatusLabelTr,
} from '../lib/format.ts';

interface Props {
  activeModelId?: string | null;
  supportedTask?: string | null;
  status: LocalModelStatus;
  device?: 'webgpu' | 'wasm' | null;
  capabilities?: DeviceCapabilities | null;
  progress?: RuntimeProgress | null;
  lastResult?: string | null;
  latencyMs?: number | null;
  tokensPerSec?: number | null;
  runtimeLabelOverride?: string | null;
  onPauseDownload?: () => void;
}

export function ExecutionStatusStrip({
  activeModelId,
  supportedTask,
  status,
  device,
  capabilities,
  progress,
  lastResult,
  latencyMs,
  tokensPerSec,
  runtimeLabelOverride,
  onPauseDownload,
}: Props) {
  const pct = typeof progress?.progress === 'number' ? Math.min(100, Math.max(0, Math.round(progress.progress))) : null;
  const taskLabel = supportedTask ? BROWSER_TASK_LABEL_TR[supportedTask] || supportedTask : '—';
  const runtimeLabel = runtimeLabelOverride
    ? runtimeLabelOverride
    : device === 'webgpu'
      ? 'WebGPU (Yerel)'
      : device === 'wasm'
        ? 'WASM (Yerel)'
        : capabilities?.hasWebGPU
          ? 'WebGPU Hazır'
          : 'WASM (Yerel)';

  const StatusIcon =
    status === 'ready' || status === 'runnable' || status === 'downloaded'
      ? CheckCircle2
      : status === 'downloading'
        ? Download
        : status === 'paused'
          ? Pause
          : status === 'running' || status === 'loading'
            ? Loader2
            : status === 'oom' || status === 'error'
              ? WifiOff
              : AlertCircle;

  const showBar = status === 'downloading' || status === 'loading';

  return (
    <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-4 sm:px-6 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-600 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <span className="text-slate-400 dark:text-slate-500">Model:</span>
          <span className="font-mono text-slate-900 dark:text-slate-100 truncate max-w-[230px]">
            {activeModelId || 'Seçilmedi'}
          </span>
        </span>
        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
        <span className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${localStatusColorClass(status)}`}>
          <StatusIcon className={`w-3.5 h-3.5 shrink-0 ${status === 'running' || status === 'loading' ? 'animate-spin' : ''}`} />
          <span>{localStatusLabelTr(status)}{pct !== null && showBar ? ` (%${pct})` : ''}</span>
        </span>
        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <Cpu className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-mono">{runtimeLabel}</span>
          {capabilities?.deviceMemoryGb ? (
            <span className="text-slate-400 tabular-nums">({capabilities.deviceMemoryGb} GB RAM)</span>
          ) : null}
        </span>
        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
        <span className="whitespace-nowrap">
          <span className="text-slate-400 dark:text-slate-500">Görev: </span>
          <span className="text-slate-800 dark:text-slate-200">{taskLabel}</span>
        </span>
        {(lastResult || typeof latencyMs === 'number') && (
          <>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 truncate max-w-[360px]">
              {lastResult && <span className="truncate">{lastResult}</span>}
              {typeof latencyMs === 'number' && latencyMs > 0 && (
                <span className="font-mono tabular-nums text-slate-500 shrink-0">
                  ({(latencyMs / 1000).toFixed(1)} sn{tokensPerSec ? `, ${tokensPerSec} tok/sn` : ''})
                </span>
              )}
            </span>
          </>
        )}
      </div>

      {showBar && (
        <div className="mt-2 space-y-1">
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 bg-slate-200 dark:bg-slate-800 rounded overflow-hidden">
              <div
                className={`h-full transition-all duration-150 ${status === 'loading' ? 'bg-cyan-500' : 'bg-blue-600'}`}
                style={{ width: `${pct ?? 10}%` }}
              />
            </div>
            {status === 'downloading' && onPauseDownload && (
              <button
                type="button"
                onClick={onPauseDownload}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <Pause className="w-3 h-3" />
                Duraklat
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500">
            <span className="truncate max-w-[420px]">
              {progress?.fileIndex && progress?.fileCount ? `[${progress.fileIndex}/${progress.fileCount}] ` : ''}
              {progress?.file || (status === 'loading' ? 'Model belleğe yükleniyor...' : 'Model parçaları akışlı indiriliyor...')}
            </span>
            <span className="tabular-nums shrink-0 inline-flex items-center gap-2">
              {progress?.loaded !== undefined && progress?.total ? (
                <span>
                  {formatBytes(progress.loaded)} / {formatBytes(progress.total)}
                </span>
              ) : null}
              {progress?.speedBytesPerSec && progress.speedBytesPerSec > 0 ? (
                <span>{formatBytes(progress.speedBytesPerSec)}/sn</span>
              ) : null}
              {progress?.etaSeconds ? (
                <span>Kalan: {formatEta(progress.etaSeconds)}</span>
              ) : null}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
