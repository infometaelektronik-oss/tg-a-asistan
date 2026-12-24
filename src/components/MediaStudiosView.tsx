import { useEffect, useRef, useState } from 'react';
import { Loader2, Play, Upload } from 'lucide-react';
import type {
  DeviceCapabilities,
  HFModelSummary,
  MediaJobDoc,
  UserSettingsData,
} from '../types/tgai.ts';
import { extractVideoFrameBase64, formatDateTimeTr } from '../lib/format.ts';
import { fetchBrowserRunnableModels } from '../lib/hfCatalog.ts';
import {
  decodeAudioFileTo16kPcm,
  localRuntime,
  type RuntimeSnapshot,
} from '../lib/localRuntime.ts';
import { addLocalMediaJob, getLocalMediaJobs } from '../lib/localStore.ts';
import { ExecutionStatusStrip } from './ExecutionStatusStrip.tsx';

interface StudioProps {
  isDark?: boolean;
  settings: UserSettingsData;
  capabilities: DeviceCapabilities | null;
  initialModelId?: string;
}

interface DetectionBox {
  label: string;
  score: number;
  box: { xmin: number; ymin: number; xmax: number; ymax: number };
}

function drawDetectionsOnCanvas(canvas: HTMLCanvasElement, imgUrl: string, boxes: DetectionBox[]) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    canvas.width = img.naturalWidth || 640;
    canvas.height = img.naturalHeight || 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const palette = ['#2563EB', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6'];
    boxes.forEach((b, idx) => {
      const color = palette[idx % palette.length];
      const x = b.box.xmin;
      const y = b.box.ymin;
      const w = b.box.xmax - b.box.xmin;
      const h = b.box.ymax - b.box.ymin;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 240));
      ctx.strokeRect(x, y, w, h);

      const label = `${b.label} ${Math.round(b.score * 100)}%`;
      const fontSize = Math.max(12, Math.round(canvas.width / 42));
      ctx.font = `600 ${fontSize}px sans-serif`;
      const textW = ctx.measureText(label).width;
      const tagH = fontSize + 8;
      const tagY = Math.max(0, y - tagH);
      ctx.fillStyle = color;
      ctx.fillRect(x, tagY, textW + 10, tagH);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(label, x + 5, tagY + fontSize);
    });
  };
  img.src = imgUrl;
}

// =========================================================================
// IMAGE STUDIO (Local Object Detection + Image Classification)
// =========================================================================
export function ImageStudioView({ settings, capabilities, initialModelId }: StudioProps) {
  const [mode, setMode] = useState<'object-detection' | 'image-classification'>('object-detection');
  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [selectedModelId, setSelectedModelId] = useState(initialModelId || '');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [detections, setDetections] = useState<DetectionBox[]>([]);
  const [labels, setLabels] = useState<Array<{ label: string; score: number }>>([]);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [history, setHistory] = useState<MediaJobDoc[]>([]);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => localRuntime.subscribe(setSnap), []);
  useEffect(() => setHistory(getLocalMediaJobs('image')), []);

  useEffect(() => {
    let active = true;
    fetchBrowserRunnableModels({ task: mode, limit: 20 }).then((list) => {
      if (!active) return;
      setModels(list);
      if (initialModelId && list.some((m) => m.id === initialModelId)) {
        setSelectedModelId(initialModelId);
      } else if (list.length > 0) {
        setSelectedModelId(list[0].id);
      }
    });
    return () => {
      active = false;
    };
  }, [mode, initialModelId]);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    setDetections([]);
    setLabels([]);
    setStatusMsg(null);
    e.target.value = '';
  };

  const handleRun = async () => {
    if (!previewUrl || !selectedModelId || running) return;
    setRunning(true);
    setStatusMsg(null);
    setDetections([]);
    setLabels([]);
    try {
      const meta = models.find((m) => m.id === selectedModelId);
      if (!(snap.activeModelId === selectedModelId && snap.status === 'ready')) {
        await localRuntime.loadModel({
          modelId: selectedModelId,
          task: mode,
          dtype: meta?.compatibility.recommendedDtype || 'q8',
          devicePreference: settings.computePreference || 'auto',
        });
      }

      if (mode === 'object-detection') {
        const res = await localRuntime.runTask<DetectionBox[]>({
          modelId: selectedModelId,
          task: 'object-detection',
          payload: { image: previewUrl, threshold: 0.45 },
        });
        setLatencyMs(res.latencyMs);
        const list = Array.isArray(res.result) ? res.result : [];
        setDetections(list);
        if (canvasRef.current) drawDetectionsOnCanvas(canvasRef.current, previewUrl, list);
        setStatusMsg(`${list.length} nesne algılandı.`);
        const job = addLocalMediaJob({
          id: `img_${Date.now()}`,
          kind: 'image',
          operation: 'object-detection',
          modelId: selectedModelId,
          engineId: res.device,
          status: 'completed',
          resultText: list.map((d) => `${d.label} (%${Math.round(d.score * 100)})`).join(', ') || 'Nesne bulunamadı',
          latencyMs: res.latencyMs,
        });
        setHistory((h) => [job, ...h]);
      } else {
        const res = await localRuntime.runTask<Array<{ label: string; score: number }>>({
          modelId: selectedModelId,
          task: 'image-classification',
          payload: { image: previewUrl, topK: 5 },
        });
        setLatencyMs(res.latencyMs);
        const list = Array.isArray(res.result) ? res.result : [];
        setLabels(list);
        setStatusMsg('Görsel sınıflandırma tamamlandı.');
        const job = addLocalMediaJob({
          id: `img_${Date.now()}`,
          kind: 'image',
          operation: 'image-classification',
          modelId: selectedModelId,
          engineId: res.device,
          status: 'completed',
          resultText: list.map((l) => `${l.label} (%${Math.round(l.score * 100)})`).join(', '),
          latencyMs: res.latencyMs,
        });
        setHistory((h) => [job, ...h]);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Görsel analizi başarısız.');
    } finally {
      setRunning(false);
    }
  };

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
        lastResult={statusMsg}
        latencyMs={latencyMs}
        onPauseDownload={
          snap.downloadingModelId === selectedModelId && snap.status === 'downloading'
            ? () => localRuntime.pauseDownload(selectedModelId)
            : undefined
        }
      />

      <div className="p-4 sm:p-6 max-w-5xl w-full mx-auto space-y-5 tg-fade-in">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Görsel Stüdyosu (Yerel)</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Nesne algılama ve görsel sınıflandırma doğrudan tarayıcınızda çalışır. Büyük metinden-görsele difüzyon modelleri tarayıcı belleği sınırını aştığı için desteklenmiyor olarak belirtilir.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => setMode('object-detection')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${mode === 'object-detection' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}
          >
            Nesne Algılama
          </button>
          <button
            onClick={() => setMode('image-classification')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${mode === 'image-classification' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}
          >
            Görsel Sınıflandırma
          </button>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="block text-xs space-y-1">
              <span className="text-slate-500 block">ONNX Görsel Modeli</span>
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[40px]"
              >
                {models.length === 0 && <option value={selectedModelId}>{selectedModelId || 'Uygun model aranıyor...'}</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>{m.id}</option>
                ))}
              </select>
            </label>

            <label className="flex items-end">
              <span className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-dashed border-slate-400 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer min-h-[40px]">
                <Upload className="w-4 h-4" />
                Görsel Seç (PNG / JPG / WebP)
                <input type="file" accept="image/*" className="hidden" onChange={handleFile} />
              </span>
            </label>
          </div>

          <button
            onClick={() => void handleRun()}
            disabled={running || !previewUrl || !selectedModelId}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white min-h-[42px]"
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {running ? 'Analiz ediliyor...' : 'Tarayıcıda Analiz Et'}
          </button>

          {previewUrl && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2">
              <div className="lg:col-span-8">
                {detections.length > 0 ? (
                  <canvas ref={canvasRef} className="w-full h-auto rounded-md border border-slate-200 dark:border-slate-800" />
                ) : (
                  <img src={previewUrl} alt="Seçilen görsel" className="w-full max-h-[420px] object-contain rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]" />
                )}
              </div>
              <div className="lg:col-span-4 space-y-2 text-xs">
                <div className="font-semibold text-slate-900 dark:text-slate-100">Algılama Sonuçları</div>
                {detections.length > 0 && (
                  <ul className="space-y-1.5 font-mono">
                    {detections.map((d, i) => (
                      <li key={i} className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1">
                        <span>{d.label}</span>
                        <span className="tabular-nums text-emerald-600 dark:text-emerald-400">%{Math.round(d.score * 100)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {labels.length > 0 && (
                  <ul className="space-y-1.5 font-mono">
                    {labels.map((l, i) => (
                      <li key={i} className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1">
                        <span>{l.label}</span>
                        <span className="tabular-nums text-emerald-600 dark:text-emerald-400">%{Math.round(l.score * 100)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {detections.length === 0 && labels.length === 0 && (
                  <p className="text-slate-500">Görsel yükleyip analizi başlattığınızda sonuçlar burada listelenir.</p>
                )}
              </div>
            </div>
          )}
        </div>

        {history.length > 0 && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            <div className="px-4 py-2.5 font-semibold text-slate-700 dark:text-slate-300">Son Görsel İşlemleri</div>
            {history.slice(0, 6).map((j) => (
              <div key={j.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-mono">{j.modelId}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-600 dark:text-slate-300">{j.resultText}</span>
                </div>
                <span className="text-slate-400 tabular-nums">{formatDateTimeTr(j.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// =========================================================================
// AUDIO STUDIO (Local Whisper STT)
// =========================================================================
export function AudioStudioView({ settings, capabilities, initialModelId }: StudioProps) {
  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [selectedModelId, setSelectedModelId] = useState(initialModelId || '');
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [history, setHistory] = useState<MediaJobDoc[]>([]);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());

  useEffect(() => localRuntime.subscribe(setSnap), []);
  useEffect(() => setHistory(getLocalMediaJobs('audio')), []);

  useEffect(() => {
    fetchBrowserRunnableModels({ task: 'automatic-speech-recognition', limit: 20 }).then((list) => {
      setModels(list);
      if (initialModelId && list.some((m) => m.id === initialModelId)) {
        setSelectedModelId(initialModelId);
      } else if (list.length > 0) {
        setSelectedModelId(list[0].id);
      }
    });
  }, [initialModelId]);

  const handleTranscribe = async () => {
    if (!audioFile || !selectedModelId || running) return;
    setRunning(true);
    setTranscript(null);
    setStatusMsg('Ses dosyası 16kHz PCM biçimine çözülüyor...');
    try {
      const pcm = await decodeAudioFileTo16kPcm(audioFile);
      const meta = models.find((m) => m.id === selectedModelId);
      if (!(snap.activeModelId === selectedModelId && snap.status === 'ready')) {
        await localRuntime.loadModel({
          modelId: selectedModelId,
          task: 'automatic-speech-recognition',
          dtype: meta?.compatibility.recommendedDtype || 'q8',
          devicePreference: settings.computePreference || 'auto',
        });
      }
      const res = await localRuntime.runTask<{ text?: string }>({
        modelId: selectedModelId,
        task: 'automatic-speech-recognition',
        payload: { audio: pcm },
      });
      const text = typeof res.result === 'string' ? res.result : res.result?.text || JSON.stringify(res.result);
      setTranscript(text);
      setLatencyMs(res.latencyMs);
      setStatusMsg('Ses metne dönüştürüldü.');
      const job = addLocalMediaJob({
        id: `aud_${Date.now()}`,
        kind: 'audio',
        operation: 'speech-to-text',
        modelId: selectedModelId,
        engineId: res.device,
        status: 'completed',
        resultText: text.slice(0, 200),
        latencyMs: res.latencyMs,
      });
      setHistory((h) => [job, ...h]);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Ses çözümleme hatası.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col min-h-[calc(100vh-56px)]">
      <ExecutionStatusStrip
        activeModelId={selectedModelId || null}
        supportedTask="automatic-speech-recognition"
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
        lastResult={statusMsg}
        latencyMs={latencyMs}
        onPauseDownload={
          snap.downloadingModelId === selectedModelId && snap.status === 'downloading'
            ? () => localRuntime.pauseDownload(selectedModelId)
            : undefined
        }
      />

      <div className="p-4 sm:p-6 max-w-5xl w-full mx-auto space-y-5 tg-fade-in">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Ses Stüdyosu (Yerel Whisper STT)</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Ses dosyalarını harici sunucuya göndermeden doğrudan tarayıcınızda ONNX Whisper modelleriyle metne dönüştürün.
          </p>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="block text-xs space-y-1">
              <span className="text-slate-500 block">ONNX Ses Tanıma Modeli</span>
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[40px]"
              >
                {models.length === 0 && <option value={selectedModelId}>{selectedModelId || 'Whisper modelleri aranıyor...'}</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>{m.id}</option>
                ))}
              </select>
            </label>

            <label className="flex items-end">
              <span className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-dashed border-slate-400 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer min-h-[40px]">
                <Upload className="w-4 h-4" />
                {audioFile ? audioFile.name : 'Ses Dosyası Seç (WAV / MP3 / OGG)'}
                <input
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setAudioFile(f);
                    setTranscript(null);
                  }}
                />
              </span>
            </label>
          </div>

          <button
            onClick={() => void handleTranscribe()}
            disabled={running || !audioFile || !selectedModelId}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white min-h-[42px]"
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {running ? 'Çözümleniyor...' : 'Metne Dönüştür'}
          </button>

          {transcript !== null && (
            <div className="p-4 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-sm whitespace-pre-wrap">
              {transcript || '(Konuşma tespit edilemedi.)'}
            </div>
          )}

          <p className="text-xs text-slate-500 pt-2 border-t border-slate-100 dark:border-slate-800">
            Not: Tarayıcı içi metinden-sese (TTS) sentezleme için tarayıcı yerleşik Web Speech API dışında büyük çok dilli ONNX TTS modelleri bu sürümde desteklenmiyor olarak işaretlenmiştir.
          </p>
        </div>

        {history.length > 0 && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            <div className="px-4 py-2.5 font-semibold text-slate-700 dark:text-slate-300">Son Ses İşlemleri</div>
            {history.slice(0, 6).map((j) => (
              <div key={j.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 truncate">
                  <span className="font-mono">{j.modelId}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span>{j.resultText}</span>
                </div>
                <span className="text-slate-400 tabular-nums">{formatDateTimeTr(j.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// =========================================================================
// VIDEO STUDIO (Client-side Frame Extraction + Local Detection)
// =========================================================================
export function VideoStudioView({ settings, capabilities }: StudioProps) {
  const [models, setModels] = useState<HFModelSummary[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [frameDataUrl, setFrameDataUrl] = useState<string | null>(null);
  const [detections, setDetections] = useState<DetectionBox[]>([]);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [snap, setSnap] = useState<RuntimeSnapshot>(localRuntime.getSnapshot());
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => localRuntime.subscribe(setSnap), []);
  useEffect(() => {
    fetchBrowserRunnableModels({ task: 'object-detection', limit: 15 }).then((list) => {
      setModels(list);
      if (list.length > 0) setSelectedModelId(list[0].id);
    });
  }, []);

  const handleVideoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg('Video karesi çıkarılıyor...');
    setDetections([]);
    try {
      const frame = await extractVideoFrameBase64(file);
      setFrameDataUrl(frame.dataUrl);
      setStatusMsg('Kare yakalandı. Yerel nesne algılama çalıştırabilirsiniz.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Video karesi alınamadı.');
    }
    e.target.value = '';
  };

  const handleAnalyzeFrame = async () => {
    if (!frameDataUrl || !selectedModelId || running) return;
    setRunning(true);
    setStatusMsg(null);
    try {
      const meta = models.find((m) => m.id === selectedModelId);
      if (!(snap.activeModelId === selectedModelId && snap.status === 'ready')) {
        await localRuntime.loadModel({
          modelId: selectedModelId,
          task: 'object-detection',
          dtype: meta?.compatibility.recommendedDtype || 'q8',
          devicePreference: settings.computePreference || 'auto',
        });
      }
      const res = await localRuntime.runTask<DetectionBox[]>({
        modelId: selectedModelId,
        task: 'object-detection',
        payload: { image: frameDataUrl, threshold: 0.45 },
      });
      setLatencyMs(res.latencyMs);
      const list = Array.isArray(res.result) ? res.result : [];
      setDetections(list);
      if (canvasRef.current) drawDetectionsOnCanvas(canvasRef.current, frameDataUrl, list);
      setStatusMsg(`Videodan yakalanan karede ${list.length} nesne algılandı.`);
      addLocalMediaJob({
        id: `vid_${Date.now()}`,
        kind: 'video',
        operation: 'frame-object-detection',
        modelId: selectedModelId,
        engineId: res.device,
        status: 'completed',
        resultText: list.map((d) => `${d.label} (%${Math.round(d.score * 100)})`).join(', ') || 'Nesne yok',
        latencyMs: res.latencyMs,
      });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Video karesi analizi başarısız.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col min-h-[calc(100vh-56px)]">
      <ExecutionStatusStrip
        activeModelId={selectedModelId || null}
        supportedTask="object-detection"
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
        lastResult={statusMsg}
        latencyMs={latencyMs}
        onPauseDownload={
          snap.downloadingModelId === selectedModelId && snap.status === 'downloading'
            ? () => localRuntime.pauseDownload(selectedModelId)
            : undefined
        }
      />

      <div className="p-4 sm:p-6 max-w-5xl w-full mx-auto space-y-5 tg-fade-in">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Video Stüdyosu (Yerel Kare Analizi)</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Videodan doğrudan tarayıcıda kare çıkarıp ONNX nesne algılama modeliyle analiz eder. Ağır video üretim modelleri tarayıcı belleği sınırını aştığı için desteklenmiyor olarak gösterilir.
          </p>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="block text-xs space-y-1">
              <span className="text-slate-500 block">ONNX Algılama Modeli</span>
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] min-h-[40px]"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>{m.id}</option>
                ))}
              </select>
            </label>

            <label className="flex items-end">
              <span className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-dashed border-slate-400 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer min-h-[40px]">
                <Upload className="w-4 h-4" />
                Video Seç (MP4 / WebM)
                <input type="file" accept="video/*" className="hidden" onChange={(e) => void handleVideoPick(e)} />
              </span>
            </label>
          </div>

          <button
            onClick={() => void handleAnalyzeFrame()}
            disabled={running || !frameDataUrl || !selectedModelId}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white min-h-[42px]"
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {running ? 'Kare analiz ediliyor...' : 'Kareyi Analiz Et'}
          </button>

          {frameDataUrl && (
            <div className="space-y-2">
              {detections.length > 0 ? (
                <canvas ref={canvasRef} className="w-full max-w-2xl h-auto rounded-md border border-slate-200 dark:border-slate-800" />
              ) : (
                <img src={frameDataUrl} alt="Yakalanan video karesi" className="w-full max-w-2xl h-auto rounded-md border border-slate-200 dark:border-slate-800" />
              )}
              {detections.length > 0 && (
                <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                  {detections.map((d) => `${d.label} (%${Math.round(d.score * 100)})`).join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
