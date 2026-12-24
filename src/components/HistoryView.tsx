import { useState } from 'react';
import { MessageSquare, Pencil, Trash2, Check, X } from 'lucide-react';
import type { ChatSessionDoc } from '../types/tgai.ts';
import { ENGINE_LABEL_TR, formatDateTimeTr } from '../lib/format.ts';

interface Props {
  chats: ChatSessionDoc[];
  onOpenChat: (chat: ChatSessionDoc) => void;
  onRenameChat: (chatId: string, title: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  onNewChat: () => void;
}

export function HistoryView({ chats, onOpenChat, onRenameChat, onDeleteChat, onNewChat }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-5 tg-fade-in">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Sohbet Geçmişi</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Firebase Firestore üzerinde kalıcı saklanan tüm kişisel sohbetleriniz.
          </p>
        </div>
        <button
          onClick={onNewChat}
          className="px-3.5 py-2 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
        >
          Yeni Sohbet
        </button>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#111827] divide-y divide-slate-200 dark:divide-slate-800">
        {chats.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Henüz kayıtlı sohbet yok.
          </div>
        ) : (
          chats.map((chat) => (
            <div key={chat.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                {editingId === chat.id ? (
                  <div className="flex items-center gap-2">
                    <input
                      autoFocus
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      className="flex-1 px-2.5 py-1 text-sm rounded border border-slate-300 dark:border-slate-700 bg-transparent"
                    />
                    <button
                      onClick={() => {
                        void onRenameChat(chat.id, draftTitle.trim() || chat.title);
                        setEditingId(null);
                      }}
                      className="p-1.5 text-emerald-500 hover:bg-emerald-500/10 rounded"
                    >
                      <Check className="w-4 h-4" />
                    </button>
                    <button onClick={() => setEditingId(null)} className="p-1.5 text-slate-400 rounded">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => onOpenChat(chat)}
                    className="text-left group block w-full"
                  >
                    <div className="font-medium text-sm text-slate-900 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors truncate">
                      {chat.title}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                      <span className="tabular-nums">{chat.messageCount} mesaj</span>
                      {chat.engineId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{ENGINE_LABEL_TR[chat.engineId] || chat.engineId}</span>
                        </>
                      )}
                      {chat.modelId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono truncate max-w-[200px]">{chat.modelId}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatDateTimeTr(chat.updatedAt)}</span>
                    </div>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => onOpenChat(chat)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <MessageSquare className="w-3.5 h-3.5" /> Aç
                </button>
                <button
                  onClick={() => {
                    setEditingId(chat.id);
                    setDraftTitle(chat.title);
                  }}
                  className="p-1.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="Yeniden adlandır"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => void onDeleteChat(chat.id)}
                  className="p-1.5 rounded border border-slate-300 dark:border-slate-700 text-rose-500 hover:bg-rose-500/10"
                  title="Sil"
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
