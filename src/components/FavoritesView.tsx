import { ExternalLink, MessageSquare, Trash2 } from 'lucide-react';
import type { FavoriteModelDoc } from '../types/tgai.ts';
import { ENGINE_LABEL_TR, formatCount } from '../lib/format.ts';

interface Props {
  favorites: FavoriteModelDoc[];
  onRemove: (modelId: string) => Promise<void>;
  onUseModel: (modelId: string, engineId?: string, browserTask?: string) => void;
  onGoToCatalog: () => void;
}

export function FavoritesView({ favorites, onRemove, onUseModel, onGoToCatalog }: Props) {
  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5 tg-fade-in">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Favori Modeller</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Tarayıcınızda saklanan (isteğe bağlı olarak bulutta eşitlenen) kişisel model listeniz.
          </p>
        </div>
        <button
          onClick={onGoToCatalog}
          className="px-3.5 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
        >
          Model Kataloğu
        </button>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] divide-y divide-slate-200 dark:divide-slate-800">
        {favorites.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Henüz favori model eklemediniz. Model kataloğundan beğendiğiniz modelleri işaretleyebilirsiniz.
          </div>
        ) : (
          favorites.map((fav) => (
            <div key={fav.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-sm font-medium break-all">{fav.modelId}</div>
                <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                  <span>{fav.task || 'Genel'}</span>
                  {fav.license && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{fav.license}</span>
                    </>
                  )}
                  {fav.recommendedEngine && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{ENGINE_LABEL_TR[fav.recommendedEngine] || fav.recommendedEngine}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatCount(fav.downloads || 0)} indirme</span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => onUseModel(fav.modelId, fav.recommendedEngine, fav.browserTask)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  {fav.browserTask && fav.browserTask !== 'text-generation' ? 'Uygun Araçta Aç' : 'Sohbette Kullan'}
                </button>
                <a
                  href={`https://huggingface.co/${fav.modelId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="Hugging Face"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  onClick={() => void onRemove(fav.modelId)}
                  className="p-2 rounded border border-slate-300 dark:border-slate-700 text-rose-500 hover:bg-rose-500/10"
                  title="Favorilerden çıkar"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
