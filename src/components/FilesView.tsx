import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, HardDrive, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { StorageInfo, StoredFileItem } from '../types/tgai.ts';
import { formatBytes, formatDateTimeTr } from '../lib/format.ts';

interface Props {
  storage: StorageInfo | null;
  onRefreshStorage: () => Promise<void>;
}

export function FilesView({ storage, onRefreshStorage }: Props) {
  const [files, setFiles] = useState<StoredFileItem[]>([]);
  const [category, setCategory] = useState('all');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    try {
      const qs = category !== 'all' ? `?category=${encodeURIComponent(category)}` : '';
      const res = await fetch(`/api/files${qs}`);
      const data = await res.json();
      if (res.ok) setFiles(data.files || []);
    } finally {
      setLoading(false);
    }
  }, [category]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setMsg(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const cat = file.type.startsWith('image/')
        ? 'image'
        : file.type.startsWith('audio/')
          ? 'audio'
          : file.type.startsWith('video/')
            ? 'video'
            : 'upload';
      form.append('category', cat);
      const res = await fetch('/api/files/upload', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Yükleme başarısız.');
      setMsg(`"${file.name}" başarıyla yüklendi (${data.file.storageMode === 'gcs' ? 'GCS Kalıcı' : 'Geçici Önbellek'}).`);
      await loadFiles();
      await onRefreshStorage();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Yükleme hatası.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDelete = async (id: string) => {
    setMsg(null);
    const res = await fetch(`/api/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      await loadFiles();
      await onRefreshStorage();
    } else {
      setMsg('Dosya silinemedi.');
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5 tg-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Dosyalar</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {storage?.persistent
              ? 'Kalıcı bulut depolama alanı.'
              : 'Dosyalar aktif oturum belleğinde saklanır ve sunucu yenilendiğinde temizlenebilir.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input ref={inputRef} type="file" className="hidden" onChange={(e) => void handleUpload(e)} />
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Yükleniyor...' : 'Dosya Yükle (Maks 25 MB)'}
          </button>
          <button
            onClick={() => void loadFiles()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Yenile
          </button>
        </div>
      </div>

      {msg && (
        <div className="text-xs px-3.5 py-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]">
          {msg}
        </div>
      )}

      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {[
          { id: 'all', label: 'Tümü' },
          { id: 'model', label: 'Modeller' },
          { id: 'upload', label: 'Yüklemeler' },
          { id: 'image', label: 'Görseller' },
          { id: 'audio', label: 'Sesler' },
          { id: 'video', label: 'Videolar' },
          { id: 'export', label: 'Dışa Aktarmalar' },
        ].map((c) => (
          <button
            key={c.id}
            onClick={() => setCategory(c.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              category === c.id
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left min-w-[640px]">
            <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F172A] text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3">Dosya Adı</th>
                <th className="px-4 py-3">Kategori</th>
                <th className="px-4 py-3">Depolama</th>
                <th className="px-4 py-3 text-right">Boyut</th>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3 text-right">İşlem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {files.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                    Bu kategoride henüz kayıtlı dosya yok.
                  </td>
                </tr>
              )}
              {files.map((f) => (
                <tr key={f.id}>
                  <td className="px-4 py-3 font-mono text-xs break-all">{f.name}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{f.category}</td>
                  <td className="px-4 py-3 text-xs">
                    <span className={`inline-flex items-center gap-1 ${f.persistent ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                      <HardDrive className="w-3 h-3" />
                      {f.persistent ? 'GCS Kalıcı' : 'Geçici'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">{formatBytes(f.sizeBytes)}</td>
                  <td className="px-4 py-3 text-xs tabular-nums text-slate-500">{formatDateTimeTr(f.createdAt)}</td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <a
                        href={f.downloadUrl}
                        className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                        title="İndir"
                      >
                        <Download className="w-4 h-4" />
                      </a>
                      <button
                        onClick={() => void handleDelete(f.id)}
                        className="p-1.5 rounded hover:bg-rose-500/10 text-rose-500"
                        title="Sil"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
