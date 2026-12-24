import { useEffect, useState } from 'react';
import { Loader2, Play } from 'lucide-react';
import type { BrowserTask, DeviceCapabilities, HFModelSummary } from '../types/tgai.ts';
import { fetchBrowserRunnableModels } from '../lib/hfCatalog.ts';
import { cosineSimilarity, localRuntime, type RuntimeSnapshot } from '../lib/localRuntime.ts';
import { ExecutionStatusStrip } from './ExecutionStatusStrip.tsx';

type ToolMode = 'feature-extraction' | 'summarization' | 'translation' | 'text-classification';

const TOOL_TABS: Array<{ id: ToolMode; label: string; hfTask: string; desc: string }> = [
  {
    id: 'feature-extraction',
    label: 'Metin Embedding & Benzerlik',
    hfTask: 'feature-extraction',
    desc: 'sentence-transformers/all-MiniLM-L6-v2 gibi embedding modellerini sohbetten ayrı olarak gerçek vektör ve kosinüs benzerliği hesabında kullanır.',
  },
  {
    id: 'summarization',
    label: 'Metin Özetleme',
    hfTask: 'summarization',
    desc: 'Uzun metinleri doğrudan tarayıcınızda özetler.',
  },
  {
    id: 'translation',
    label: 'Çeviri',
    hfTask: 'translation',
    desc: 'ONNX çeviri modellerini yerel olarak çalıştırır.',
  },
  {
    id: 'text-classification',
    label: 'Metin Sınıflandırma',
    hfTask: 'text-classification',
    desc: 'Duygu analizi ve etiket sınıflandırma skorlarını üretir.',
  },
];

interface Props {
  capabilities: DeviceCapabilities | null;
  initialMode?: ToolMode;
  initialModelId?: string;
}

export function ModelToolsView({ capabilities, initialMode, initialModelId }: Props) {
  const [mode, setMode] = useState<ToolMode>(initialMode || 'feature-extraction');
  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [selectedModelId, setSelectedModelId] = useState(initialModelId || '');
  const [loadingModels, setLoadingModels] = useState(false);

  const [textA, setTextA] = useState('');
  const [textB, setTextB] = useState('');
  const [output, setOutput] = useState<string | null>(null);
  const [similarityScore, setSimilarityScore] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());

  useEffect(() => localRuntime.subscribe(setSnap), []);

  useEffect(() => {
    if (initialMode) setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (initialModelId) setSelectedModelId(initialModelId);
  }, [initialModelId]);

  useEffect(() => {
    let active = true;
    const def = TOOL_TABS.find((t) => t.id === mode)!;
    setLoadingModels(true);
    setOutput(null);
    setSimilarityScore(null);
    setError(null);
    void fetchBrowserRunnableModels({ task: def.hfTask, limit: 20 })
      .then((list) => {
        if (!active) return;
        setModels(list);
        if (list.length > 0 && (!initialModelId || !list.some((m) => m.id === selectedModelId))) {
          setSelectedModelId(list[0].id);
        }
      })
      .finally(() => {
        if (active) setLoadingModels(false);
      });
    return () => {
      active = false;
    };
  }, [mode]);

  const handleRun = async () => {
    if (!selectedModelId || !textA.trim() || running) return;
    setRunning(true);
    setError(null);
    setOutput(null);
    setSimilarityScore(null);

    try {
      if (mode === 'feature-extraction') {
        const texts = textB.trim() ? [textA.trim(), textB.trim()] : [textA.trim()];
        const res = await localRuntime.runTask<number[][]>({
          modelId: selectedModelId,
          task: 'feature-extraction' as BrowserTask,
          payload: { texts },
        });
        setLatencyMs(res.latencyMs);
        const vectors = res.result;
        if (Array.isArray(vectors) && vectors.length >= 2) {
          const sim = cosineSimilarity(vectors[0], vectors[1]);
          setSimilarityScore(sim);
          setOutput(`Vektör boyutu: ${vectors[0].length}\nİlk 8 bileşen (Metin A): ${vectors[0].slice(0, 8).map((v) => v.toFixed(4)).join(', ')}`);
        } else if (Array.isArray(vectors) && vectors[0]) {
          setOutput(`Vektör boyutu: ${vectors[0].length}\nİlk 12 bileşen: ${vectors[0].slice(0, 12).map((v) => v.toFixed(4)).join(', ')}`);
        }
      } else if (mode === 'summarization') {
        const res = await localRuntime.runTask<Array<{ summary_text?: string }>>({
          modelId: selectedModelId,
          task: 'summarization',
          payload: { text: textA.trim(), maxLength: 160 },
        });
        setLatencyMs(res.latencyMs);
        setOutput(res.result?.[0]?.summary_text || JSON.stringify(res.result, null, 2));
      } else if (mode === 'translation') {
        const res = await localRuntime.runTask<Array<{ translation_text?: string }>>({
          modelId: selectedModelId,
          task: 'translation',
          payload: { text: textA.trim() },
        });
        setLatencyMs(res.latencyMs);
        setOutput(res.result?.[0]?.translation_text || JSON.stringify(res.result, null, 2));
      } else if (mode === 'text-classification') {
        const res = await localRuntime.runTask<Array<{ label: string; score: number }>>({
          modelId: selectedModelId,
          task: 'text-classification',
          payload: { text: textA.trim(), topK: 5 },
        });
        setLatencyMs(res.latencyMs);
        setOutput(
          Array.isArray(res.result)
            ? res.result.map((r) => `${r.label}: %${(r.score * 100).toFixed(1)}`).join('\n')
            : JSON.stringify(res.result, null, 2),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Yerel görev çalıştırılamadı.');
    } finally {
      setRunning(false);
    }
  };

  const activeDef = TOOL_TABS.find((t) => t.id === mode)!;

  return (
    <div className="flex flex-col min-h-[calc(100vh-56px)]">
      <ExecutionStatusStrip
        activeModelId={selectedModelId || null}
        supportedTask={mode}
        status={
          snap.downloadingModelId === selectedModelId && snap.status === 'downloading'
            ? 'downloading'
            : snap.activeModelId === selectedModelId
              ? snap.status
              : selectedModelId
                ? 'runnable'
                : 'not_downloaded'
        }
        device={snap.activeModelId === selectedModelId ? snap.device : null}
        capabilities={capabilities}
        progress={
          snap.downloadingModelId === selectedModelId || snap.activeModelId === selectedModelId
            ? snap.progress
            : null
        }
        latencyMs={latencyMs}
        onPauseDownload={
          snap.downloadingModelId === selectedModelId && snap.status === 'downloading'
            ? () => localRuntime.pauseDownload(selectedModelId)
            : undefined
        }
      />

      <div className="p-4 sm:p-6 max-w-5xl w-full mx-auto space-y-5 tg-fade-in">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Görev Araçları (Yerel Tarayıcı)</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Embedding, özetleme, çeviri ve sınıflandırma modelleri kendi görevlerine özel olarak doğrudan tarayıcınızda çalıştırılır.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TOOL_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setMode(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                mode === t.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-400">{activeDef.desc}</p>

          <label className="block text-xs space-y-1">
            <span className="text-slate-500 block">Model (Yalnızca bu görevi destekleyen ONNX modeller)</span>
            <select
              value={selectedModelId}
              onChange={(e) => setSelectedModelId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[40px]"
            >
              {loadingModels && <option value="">Tarayıcıda çalışabilen modeller yükleniyor...</option>}
              {!loadingModels && models.length === 0 && (
                <option value={selectedModelId}>{selectedModelId || 'Bu görev için uygun ONNX modeli bulunamadı'}</option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>{m.id}</option>
              ))}
            </select>
          </label>

          <label className="block text-xs space-y-1">
            <span className="text-slate-500 block">{mode === 'feature-extraction' ? 'Metin A' : 'Giriş Metni'}</span>
            <textarea
              rows={4}
              value={textA}
              onChange={(e) => setTextA(e.target.value)}
              placeholder="Metni buraya yazın..."
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-transparent"
            />
          </label>

          {mode === 'feature-extraction' && (
            <label className="block text-xs space-y-1">
              <span className="text-slate-500 block">Metin B (isteğe bağlı — kosinüs benzerlik hesabı için)</span>
              <textarea
                rows={3}
                value={textB}
                onChange={(e) => setTextB(e.target.value)}
                placeholder="Karşılaştırılacak ikinci metin..."
                className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-transparent"
              />
            </label>
          )}

          <button
            onClick={() => void handleRun()}
            disabled={running || !selectedModelId || !textA.trim()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white min-h-[42px]"
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {running ? 'Yerel olarak çalışıyor...' : 'Tarayıcıda Çalıştır'}
          </button>

          {error && (
            <div className="p-3 rounded-md border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          {similarityScore !== null && (
            <div className="p-4 rounded-md border border-emerald-500/40 bg-emerald-50/60 dark:bg-emerald-950/20">
              <div className="text-xs text-slate-600 dark:text-slate-400">Anlamsal Benzerlik (Kosinüs)</div>
              <div className="font-mono text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
                %{(similarityScore * 100).toFixed(2)}
              </div>
            </div>
          )}

          {output && (
            <pre className="p-4 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-xs font-mono whitespace-pre-wrap break-words">
              {output}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
