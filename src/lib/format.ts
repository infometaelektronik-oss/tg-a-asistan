import type { EngineStatus, LocalModelStatus, TaskCategory } from '../types/tgai.ts';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatCount(num: number): string {
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}B`;
  return String(num);
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  if (seconds <= 0) return '0 sn';
  if (seconds < 60) return `${seconds} sn`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return `${mins} dk ${secs} sn`;
  const hrs = Math.floor(mins / 60);
  return `${hrs} sa ${mins % 60} dk`;
}

export function formatDateTr(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('tr-TR', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTimeTr(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('tr-TR', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function statusColorClass(status: EngineStatus): string {
  switch (status) {
    case 'ready':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'approval_required':
    case 'quota_limited':
    case 'payment_required':
      return 'text-amber-600 dark:text-amber-400';
    case 'offline':
    case 'error':
      return 'text-rose-600 dark:text-rose-400';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

export function localStatusLabelTr(status: LocalModelStatus): string {
  switch (status) {
    case 'catalog':
      return 'Katalogda mevcut';
    case 'runnable':
      return 'Tarayıcıda çalıştırılabilir';
    case 'not_downloaded':
      return 'İndirilmedi';
    case 'downloading':
      return 'İndiriliyor';
    case 'paused':
      return 'Duraklatıldı (Devam edilebilir)';
    case 'downloaded':
      return 'İndirildi (Yüklemeye hazır)';
    case 'loading':
      return 'Belleğe yükleniyor';
    case 'ready':
      return 'Bellekte hazır';
    case 'running':
      return 'Çalışıyor';
    case 'oom':
      return 'Bellek yetersiz';
    case 'unsupported':
      return 'Desteklenmiyor';
    case 'error':
      return 'Hata oluştu';
  }
}

export function localStatusColorClass(status: LocalModelStatus): string {
  switch (status) {
    case 'ready':
    case 'runnable':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'downloaded':
      return 'text-cyan-600 dark:text-cyan-400';
    case 'running':
    case 'downloading':
    case 'loading':
      return 'text-blue-600 dark:text-blue-400';
    case 'paused':
      return 'text-amber-600 dark:text-amber-400';
    case 'oom':
    case 'error':
      return 'text-rose-600 dark:text-rose-400';
    case 'unsupported':
      return 'text-amber-600 dark:text-amber-400';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

export const TASK_CATEGORIES: Array<{ id: TaskCategory; label: string }> = [
  { id: 'all', label: 'Tümü' },
  { id: 'browser-ready', label: 'Tarayıcıda Çalışır (ONNX)' },
  { id: 'chat', label: 'Sohbet ve Metin Üretimi' },
  { id: 'coding', label: 'Kodlama ve Yazılım' },
  { id: 'reasoning', label: 'Akıl Yürütme' },
  { id: 'math', label: 'Matematik' },
  { id: 'summarization', label: 'Metin Özetleme' },
  { id: 'translation', label: 'Çeviri' },
  { id: 'classification', label: 'Metin Sınıflandırma' },
  { id: 'embedding', label: 'Metin Embedding' },
  { id: 'image-generation', label: 'Görsel Üretimi' },
  { id: 'image-understanding', label: 'Görsel Analizi' },
  { id: 'object-detection', label: 'Nesne Algılama' },
  { id: 'speech-recognition', label: 'Ses Tanıma (STT)' },
  { id: 'text-to-speech', label: 'Metinden Ses (TTS)' },
  { id: 'audio-processing', label: 'Ses İşleme' },
  { id: 'video-processing', label: 'Video İşleme' },
  { id: 'document-analysis', label: 'Belge Analizi' },
  { id: 'ocr', label: 'OCR' },
  { id: 'multimodal', label: 'Çok Modlu Modeller' },
  { id: 'uncensored', label: 'Sansürsüz (Uncensored)' },
  { id: 'less-restrictive', label: 'Az Kısıtlayıcı' },
  { id: 'roleplay', label: 'Rol Yapma & Yaratıcı' },
  { id: 'instruct', label: 'Talimat Takip' },
];

export const BROWSER_TASK_LABEL_TR: Record<string, string> = {
  'text-generation': 'Sohbet / Metin Üretimi',
  summarization: 'Metin Özetleme',
  translation: 'Çeviri',
  'text-classification': 'Metin Sınıflandırma',
  'feature-extraction': 'Metin Embedding',
  'object-detection': 'Nesne Algılama',
  'automatic-speech-recognition': 'Ses Tanıma (STT)',
  'image-classification': 'Görsel Sınıflandırma',
  'zero-shot-image-classification': 'Sıfır Örnekli Görsel Analizi',
};

export const CODING_LANGUAGES = [
  'python',
  'javascript',
  'typescript',
  'html',
  'css',
  'java',
  'c',
  'cpp',
  'csharp',
  'php',
  'kotlin',
  'swift',
  'go',
  'rust',
  'sql',
  'bash',
] as const;

export const CODING_LANGUAGE_LABELS: Record<string, string> = {
  python: 'Python',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  html: 'HTML',
  css: 'CSS',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  php: 'PHP',
  kotlin: 'Kotlin',
  swift: 'Swift',
  go: 'Go',
  rust: 'Rust',
  sql: 'SQL',
  bash: 'Bash',
};

export const ENGINE_LABEL_TR: Record<string, string> = {
  'transformers-js': 'Yerel (Transformers.js)',
  webgpu: 'Yerel WebGPU',
  wasm: 'Yerel WASM',
  'hf-inference': 'HF Inference',
  'hf-router': 'HF Sağlayıcılar',
  gemini: 'Gemini (İsteğe Bağlı)',
};

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Dosya okunamadı.'));
    reader.readAsDataURL(file);
  });
}

export function extractVideoFrameBase64(file: File): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(1, Math.max(0, video.duration / 4));
    };
    video.onseeked = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(video.videoWidth || 640, 1280);
      canvas.height = Math.round((canvas.width / Math.max(1, video.videoWidth || 640)) * (video.videoHeight || 360));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error('Video karesi yakalanamadı.'));
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      URL.revokeObjectURL(url);
      resolve({ base64: dataUrl.split(',')[1] || '', mimeType: 'image/jpeg', dataUrl });
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Video dosyası çözümlenemedi.'));
    };
  });
}
