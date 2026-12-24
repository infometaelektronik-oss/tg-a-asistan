import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Code2,
  HardDriveDownload,
  Layers,
  MessageSquare,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type {
  CachedModelRecord,
  ChatSessionDoc,
  DeviceCapabilities,
  FavoriteModelDoc,
  NavSection,
} from '../types/tgai.ts';
import { formatBytes, formatDateTimeTr } from '../lib/format.ts';
import { localRuntime } from '../lib/localRuntime.ts';

interface Props {
  capabilities: DeviceCapabilities | null;
  chats: ChatSessionDoc[];
  favorites: FavoriteModelDoc[];
  onNavigate: (section: NavSection) => void;
  onOpenChat: (chat: ChatSessionDoc) => void;
}

export function DashboardView({
  capabilities,
  chats,
  favorites,
  onNavigate,
  onOpenChat,
}: Props) {
  const [cached, setCached] = useState<CachedModelRecord[]>([]);

  useEffect(() => {
    void localRuntime.syncCacheSizes().then(setCached);
  }, []);

  const completeModels = cached.filter((m) => m.isComplete !== false);
  const partialModels = cached.filter((m) => m.isComplete === false);
  const totalCacheBytes = cached.reduce((acc, m) => acc + (m.sizeBytes || m.downloadedBytes || 0), 0);
  const runtimeLabel = capabilities?.hasWebGPU ? 'WebGPU' : 'WASM';

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6 tg-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            TG AI
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Ücretsiz, sınırsız ve doğrudan tarayıcınızda çalışan kişisel yapay zekâ çalışma alanı.
          </p>
        </div>
        <button
          onClick={() => onNavigate('chat')}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap min-h-[40px]"
        >
          <MessageSquare className="w-4 h-4" />
          Sohbete Başla
        </button>
      </div>

      {/* Real Local Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4 space-y-1">
          <div className="text-xs text-slate-500">Önbellekteki Modeller</div>
          <div className="font-mono text-2xl font-semibold tabular-nums">{completeModels.length}</div>
          <div className="text-xs text-slate-500">
            {partialModels.length > 0 ? `${partialModels.length} yarım indirme` : 'Çevrimdışı hazır'}
          </div>
        </div>
        <div className="p-4 space-y-1">
          <div className="text-xs text-slate-500">Çalışma Ortamı</div>
          <div className="font-display text-2xl font-semibold">{runtimeLabel}</div>
          <div className="text-xs text-slate-500 truncate">
            {capabilities?.deviceMemoryGb ? `${capabilities.deviceMemoryGb} GB RAM` : 'Tarayıcı içi yerel'}
          </div>
        </div>
        <div className="p-4 space-y-1">
          <div className="text-xs text-slate-500">Model Önbelleği</div>
          <div className="font-mono text-2xl font-semibold tabular-nums">{formatBytes(totalCacheBytes)}</div>
          <div className="text-xs text-slate-500">
            {capabilities?.storageQuotaBytes ? `Kota: ~${formatBytes(capabilities.storageQuotaBytes)}` : 'IndexedDB / Cache API'}
          </div>
        </div>
        <div className="p-4 space-y-1">
          <div className="text-xs text-slate-500">Kayıtlı Sohbet · Favori</div>
          <div className="font-mono text-2xl font-semibold tabular-nums">
            {chats.length} · {favorites.length}
          </div>
          <div className="text-xs text-slate-500">Yerel tarayıcı belleği</div>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {[
          {
            id: 'chat' as NavSection,
            icon: MessageSquare,
            title: 'Yerel Sohbet',
            desc: 'API anahtarı olmadan ONNX sohbet modellerini doğrudan çalıştır.',
          },
          {
            id: 'catalog' as NavSection,
            icon: Layers,
            title: 'Canlı HF Kataloğu',
            desc: '19 görev kategorisinde açık kaynak ve sansürsüz modelleri keşfet.',
          },
          {
            id: 'models' as NavSection,
            icon: HardDriveDownload,
            title: 'Model Yönetimi',
            desc: 'Önbellekteki modelleri indir, yükle, boşalt veya sil.',
          },
          {
            id: 'tools' as NavSection,
            icon: Wrench,
            title: 'Görev Araçları',
            desc: 'Embedding benzerliği, özetleme, çeviri ve metin sınıflandırma.',
          },
          {
            id: 'coding' as NavSection,
            icon: Code2,
            title: 'Kodlama Merkezi',
            desc: '16 dilde kod düzenleyici, yerel asistan ve ZIP dışa aktarma.',
          },
          {
            id: 'image' as NavSection,
            icon: Sparkles,
            title: 'Görsel, Ses & Video',
            desc: 'Nesne algılama, Whisper ses tanıma ve video kare analizi.',
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.id}
              onClick={() => onNavigate(card.id)}
              className="text-left border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] hover:border-blue-500/60 p-4 transition-colors group"
            >
              <div className="flex items-center justify-between mb-2">
                <Icon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
              </div>
              <div className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                {card.title}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{card.desc}</div>
            </button>
          );
        })}
      </div>

      {/* Recent Chats */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold">Son Sohbetler</h2>
          <button
            onClick={() => onNavigate('history')}
            className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
          >
            Tümünü gör
          </button>
        </div>
        {chats.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            Henüz kayıtlı sohbet yok. Yeni sohbet başlatarak ilk yerel konuşmanızı oluşturabilirsiniz.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {chats.slice(0, 6).map((c) => (
              <button
                key={c.id}
                onClick={() => onOpenChat(c)}
                className="w-full px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 flex items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate text-slate-900 dark:text-slate-100">{c.title}</div>
                  <div className="text-xs text-slate-500 font-mono truncate mt-0.5">
                    {c.modelId || 'Model seçilmedi'}
                    {c.lastMessagePreview ? ` · ${c.lastMessagePreview}` : ''}
                  </div>
                </div>
                <span className="text-xs text-slate-400 tabular-nums shrink-0">{formatDateTimeTr(c.updatedAt)}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
