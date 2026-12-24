import { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, LogOut, Save, Trash2 } from 'lucide-react';
import type { ComputePreference, DeviceCapabilities, UserSettingsData } from '../types/tgai.ts';
import { localRuntime } from '../lib/localRuntime.ts';
import { colabClient, type ColabState } from '../lib/colabClient.ts';
import { ColabGpuPanel } from './ColabGpuPanel.tsx';

interface Props {
  settings: UserSettingsData;
  capabilities: DeviceCapabilities | null;
  userEmail?: string | null;
  onSave: (next: UserSettingsData) => Promise<void>;
  onSignInOptional: () => Promise<void>;
  onSignOutOptional: () => Promise<void>;
}

export function SettingsView({
  settings,
  capabilities,
  userEmail,
  onSave,
  onSignInOptional,
  onSignOutOptional,
}: Props) {
  const [draft, setDraft] = useState<UserSettingsData>(settings);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [hasHfToken, setHasHfToken] = useState<boolean | null>(null);
  const [colabState, setColabState] = useState<ColabState>(colabClient.getState());

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    const unsub = colabClient.subscribe(setColabState);
    void fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { env?: { hasHfToken?: boolean } } | null) => {
        if (d?.env && typeof d.env.hasHfToken === 'boolean') {
          setHasHfToken(d.env.hasHfToken);
        }
      })
      .catch(() => {});
    return unsub;
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setMsg(null);
    try {
      await onSave(draft);
      setMsg('Ayarlar kaydedildi.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Ayarlar kaydedilemedi.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearCache = async () => {
    setMsg(null);
    await localRuntime.clearAllCachedModels();
    setMsg('İndirilen tüm model ağırlıkları tarayıcı önbelleğinden temizlendi. Sohbet ve ayar verileriniz korundu.');
  };

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-6 tg-fade-in">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Ayarlar</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          TG AI doğrudan tarayıcınızda çalışır; herhangi bir API anahtarı veya ücretli servis ayarı gerekmez.
        </p>
      </div>

      {msg && (
        <div className="text-xs px-3.5 py-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827]">
          {msg}
        </div>
      )}

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-5 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300 block">Arayüz Teması</span>
            <select
              value={draft.theme}
              onChange={(e) => setDraft({ ...draft, theme: e.target.value as 'dark' | 'light' })}
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] min-h-[42px]"
            >
              <option value="dark">Koyu Mühendislik Stüdyosu</option>
              <option value="light">Açık Tema</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300 block">Yerel Çalıştırma Ortamı</span>
            <select
              value={draft.computePreference || 'auto'}
              onChange={(e) => setDraft({ ...draft, computePreference: e.target.value as ComputePreference })}
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] min-h-[42px]"
            >
              <option value="auto">Otomatik ({capabilities?.hasWebGPU ? 'WebGPU -> WASM' : 'WASM'})</option>
              <option value="webgpu">WebGPU (Destekleniyorsa)</option>
              <option value="wasm">WASM (CPU)</option>
            </select>
          </label>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300 block">Varsayılan Sistem Talimatı</span>
          <textarea
            rows={3}
            value={draft.defaultSystemPrompt}
            onChange={(e) => setDraft({ ...draft, defaultSystemPrompt: e.target.value })}
            className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-transparent"
          />
        </label>

        <div className="pt-2">
          <button
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white min-h-[42px]"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Kaydediliyor...' : 'Ayarları Kaydet'}
          </button>
        </div>
      </div>

      {/* Saved Server Tokens & Keys (read-only status, never exposes secret values) */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 space-y-3">
        <div>
          <h2 className="font-display text-sm font-semibold">Kayıtlı Token ve Anahtar Durumu</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Sunucuda kayıtlı anahtarlar tekrar girilmeden otomatik kullanılır; güvenlik nedeniyle değerleri ekranda gösterilmez.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F172A]">
            <span className="font-mono text-slate-700 dark:text-slate-300">Colab API Key</span>
            <span
              className={`inline-flex items-center gap-1 font-medium ${
                colabState.envKeyConfigured || colabState.savedKeyOnServer
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500'
              }`}
            >
              {(colabState.envKeyConfigured || colabState.savedKeyOnServer) && (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              {colabState.envKeyConfigured
                ? 'Kayıtlı (Sırlar)'
                : colabState.savedKeyOnServer
                  ? 'Kayıtlı (Oturum)'
                  : 'Tanımlı değil'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F172A]">
            <span className="font-mono text-slate-700 dark:text-slate-300">Hugging Face Token</span>
            <span
              className={`inline-flex items-center gap-1 font-medium ${
                hasHfToken ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'
              }`}
            >
              {hasHfToken && <CheckCircle2 className="w-3.5 h-3.5" />}
              {hasHfToken === null ? 'Kontrol ediliyor...' : hasHfToken ? 'Kayıtlı (Sırlar)' : 'Gerekmiyor (Açık)'}
            </span>
          </div>
        </div>
      </div>

      {/* Optional Google Colab GPU Worker */}
      <ColabGpuPanel />

      {/* Model Cache Cleanup */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="font-display text-sm font-semibold">Tarayıcı Model Önbelleği</div>
          <p className="text-xs text-slate-500">
            Sohbet geçmişiniz, ayarlarınız ve favorileriniz ayrı tutulur; bu işlem yalnızca indirilen ONNX model dosyalarını siler.
          </p>
        </div>
        <button
          onClick={() => void handleClearCache()}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-rose-300 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 whitespace-nowrap"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Model Önbelleğini Temizle
        </button>
      </div>

      {/* Optional Google Sync */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="font-display text-sm font-semibold">Bulut Eşitleme (İsteğe Bağlı)</div>
          <p className="text-xs text-slate-500">
            {userEmail
              ? `Bağlı hesap: ${userEmail}. Sohbetler ve favoriler ayrıca bulutta eşitlenir.`
              : 'TG AI giriş yapmadan yerel olarak çalışır. İsterseniz Google hesabınızı bağlayıp verilerinizi buluta da yedekleyebilirsiniz.'}
          </p>
        </div>
        {userEmail ? (
          <button
            onClick={() => void onSignOutOptional()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Bağlantıyı Kes
          </button>
        ) : (
          <button
            onClick={() => void onSignInOptional()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Cloud className="w-3.5 h-3.5" />
            Google ile Bağla
          </button>
        )}
      </div>
    </div>
  );
}
