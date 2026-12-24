import { useCallback, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AudioLines,
  Cloud,
  Code2,
  FolderOpen,
  HardDriveDownload,
  Heart,
  History,
  Home,
  Image as ImageIcon,
  Layers,
  LogOut,
  Menu,
  MessageSquarePlus,
  Moon,
  Settings,
  Sun,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { auth, googleProvider } from './lib/firebase.ts';
import {
  addChatMessage,
  addFavorite,
  createChatSession,
  deleteChatSession,
  listChatMessages,
  listChats,
  listFavorites,
  loadUserSettings,
  removeFavorite,
  saveUserSettings,
  updateChatSession,
} from './lib/firestoreStore.ts';
import {
  createLocalChat,
  deleteLocalChat,
  getLocalChats,
  getLocalFavorites,
  getLocalMessages,
  getLocalSettings,
  saveLocalFavorites,
  saveLocalMessages,
  setLocalSettings,
} from './lib/localStore.ts';
import { localRuntime } from './lib/localRuntime.ts';
import { colabClient } from './lib/colabClient.ts';
import type {
  ChatMessageDoc,
  ChatSessionDoc,
  DeviceCapabilities,
  FavoriteModelDoc,
  HFModelSummary,
  NavSection,
  StorageInfo,
  UserSettingsData,
} from './types/tgai.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { ChatView } from './components/ChatView.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { ModelCatalogView } from './components/ModelCatalogView.tsx';
import { MyModelsView } from './components/MyModelsView.tsx';
import { CodingCenterView } from './components/CodingCenterView.tsx';
import { ModelToolsView } from './components/ModelToolsView.tsx';
import { AudioStudioView, ImageStudioView, VideoStudioView } from './components/MediaStudiosView.tsx';
import { FilesView } from './components/FilesView.tsx';
import { FavoritesView } from './components/FavoritesView.tsx';
import { SettingsView } from './components/SettingsView.tsx';

type ToolMode = 'feature-extraction' | 'summarization' | 'translation' | 'text-classification';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Ana sayfa', icon: Home },
  { id: 'chat', label: 'Yeni sohbet', icon: MessageSquarePlus },
  { id: 'history', label: 'Sohbet geçmişi', icon: History },
  { id: 'catalog', label: 'Model kataloğu', icon: Layers },
  { id: 'models', label: 'Model yönetimi', icon: HardDriveDownload },
  { id: 'tools', label: 'Görev araçları', icon: Wrench },
  { id: 'coding', label: 'Kodlama', icon: Code2 },
  { id: 'image', label: 'Görsel analizi', icon: ImageIcon },
  { id: 'audio', label: 'Ses (STT)', icon: AudioLines },
  { id: 'video', label: 'Video analizi', icon: Video },
  { id: 'files', label: 'Dosyalar', icon: FolderOpen },
  { id: 'favorites', label: 'Favoriler', icon: Heart },
  { id: 'settings', label: 'Ayarlar', icon: Settings },
];

function TGAIStudio() {
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [section, setSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Instant offline-safe local state (opens immediately without login!)
  const [settings, setSettings] = useState<UserSettingsData>(() => getLocalSettings());
  const [isDark, setIsDark] = useState<boolean>(() => getLocalSettings().theme !== 'light');
  const [capabilities, setCapabilities] = useState<DeviceCapabilities | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);

  const [chats, setChats] = useState<ChatSessionDoc[]>(() => getLocalChats());
  const [activeChat, setActiveChat] = useState<ChatSessionDoc | null>(null);
  const [messages, setMessages] = useState<ChatMessageDoc[]>([]);
  const [favorites, setFavorites] = useState<FavoriteModelDoc[]>(() => getLocalFavorites());

  const [preferredModelId, setPreferredModelId] = useState('');
  const [toolInitialMode, setToolInitialMode] = useState<ToolMode>('feature-extraction');
  const [toolInitialModelId, setToolInitialModelId] = useState('');
  const [imageInitialModelId, setImageInitialModelId] = useState('');
  const [audioInitialModelId, setAudioInitialModelId] = useState('');

  // Sync Tailwind v4 .dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  // Detect WebGPU/WASM capabilities and auto-reconnect saved Colab GPU session on boot
  useEffect(() => {
    void localRuntime.checkDevice().then(setCapabilities);
    void colabClient.autoConnect();
  }, []);

  // Optional auth listener for cloud backup sync (non-blocking)
  useEffect(() => {
    try {
      const unsub = onAuthStateChanged(auth, (u) => {
        setUser(u);
      });
      return unsub;
    } catch {
      return undefined;
    }
  }, []);

  const refreshStorage = useCallback(async () => {
    try {
      const res = await fetch('/api/storage');
      if (res.ok) setStorage(await res.json());
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void refreshStorage();
  }, [refreshStorage]);

  // Merge cloud data quietly if user voluntarily signed in
  useEffect(() => {
    if (!user) return;
    let active = true;
    const syncIn = async () => {
      try {
        const [remoteSettings, remoteChats, remoteFavs] = await Promise.all([
          loadUserSettings(user.uid),
          listChats(user.uid),
          listFavorites(user.uid),
        ]);
        if (!active) return;
        const localSettings = getLocalSettings();
        if (remoteSettings) {
          const mergedSettings: UserSettingsData = {
            ...localSettings,
            ...remoteSettings,
            ownerId: user.uid,
          };
          setSettings(mergedSettings);
          setLocalSettings(mergedSettings);
          setIsDark(mergedSettings.theme !== 'light');
        }

        // Merge chats without deleting local ones
        const chatMap = new Map<string, ChatSessionDoc>();
        for (const c of getLocalChats()) chatMap.set(c.id, c);
        for (const c of remoteChats) chatMap.set(c.id, c);
        const mergedChats = Array.from(chatMap.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setChats(mergedChats);

        const favMap = new Map<string, FavoriteModelDoc>();
        for (const f of getLocalFavorites()) favMap.set(f.modelId, f);
        for (const f of remoteFavs) favMap.set(f.modelId, f);
        const mergedFavs = Array.from(favMap.values());
        setFavorites(mergedFavs);
        saveLocalFavorites(mergedFavs);
      } catch {
        // Keep local data silently if account has no Firestore access or offline
      }
    };
    void syncIn();
    return () => {
      active = false;
    };
  }, [user]);

  const handleSignInOptional = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google bağlantısı kurulamadı.');
    }
  };

  const handleSignOutOptional = async () => {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
  };

  const handleToggleTheme = async () => {
    const nextDark = !isDark;
    setIsDark(nextDark);
    const next = { ...settings, theme: (nextDark ? 'dark' : 'light') as 'dark' | 'light' };
    setSettings(next);
    setLocalSettings(next);
    if (user) {
      try {
        await saveUserSettings(user.uid, { ...next, ownerId: user.uid });
      } catch {
        // non-blocking
      }
    }
  };

  const handleSaveSettings = async (next: UserSettingsData) => {
    setSettings(next);
    setLocalSettings(next);
    setIsDark(next.theme !== 'light');
    if (user) {
      try {
        await saveUserSettings(user.uid, { ...next, ownerId: user.uid });
      } catch {
        // local save already succeeded
      }
    }
  };

  const handleOpenChat = async (chat: ChatSessionDoc) => {
    setActiveChat(chat);
    setPreferredModelId(chat.modelId || '');
    setSection('chat');
    setMobileMenuOpen(false);
    const localMsgs = getLocalMessages(chat.id);
    if (localMsgs.length > 0) {
      setMessages(localMsgs);
    } else if (user) {
      try {
        const remoteMsgs = await listChatMessages(user.uid, chat.id);
        setMessages(remoteMsgs);
        saveLocalMessages(chat.id, remoteMsgs);
      } catch {
        setMessages([]);
      }
    } else {
      setMessages([]);
    }
  };

  const handleNewChat = () => {
    setActiveChat(null);
    setMessages([]);
    setSection('chat');
    setMobileMenuOpen(false);
  };

  const handleCreateChatIfNeeded = async (
    firstPrompt: string,
    modelId: string,
    engineId: string,
    systemPrompt: string,
  ): Promise<string> => {
    if (activeChat) return activeChat.id;
    const id = `chat_${Date.now()}`;
    const title = firstPrompt.trim().slice(0, 60) || 'Yeni Sohbet';
    const created = createLocalChat({ id, title, modelId, engineId, systemPrompt });
    setActiveChat(created);
    setChats((prev) => [created, ...prev]);

    if (user) {
      try {
        await createChatSession(user.uid, { id, title, modelId, engineId, systemPrompt });
      } catch {
        // local persistence already succeeded
      }
    }
    return created.id;
  };

  const handlePersistMessage = async (
    chatId: string,
    msg: Omit<ChatMessageDoc, 'ownerId' | 'chatId' | 'createdAt'>,
  ) => {
    const full: ChatMessageDoc = {
      ...msg,
      ownerId: user?.uid || 'local',
      chatId,
      createdAt: new Date().toISOString(),
    };
    const nextList = [...getLocalMessages(chatId), full];
    saveLocalMessages(chatId, nextList);

    if (user) {
      try {
        await addChatMessage(user.uid, chatId, msg);
      } catch {
        // local persistence already succeeded
      }
    }
  };

  const handleReplaceAllMessages = (chatId: string, msgs: ChatMessageDoc[]) => {
    saveLocalMessages(chatId, msgs);
  };

  const handleUpdateChatMeta = async (
    chatId: string,
    patch: { title?: string; modelId?: string; engineId?: string; messageCount?: number; lastMessagePreview?: string },
  ) => {
    const now = new Date().toISOString();
    setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, ...patch, updatedAt: now } : c)));
    setActiveChat((prev) => (prev && prev.id === chatId ? { ...prev, ...patch } : prev));
    // Persist locally
    const allLocal = getLocalChats().map((c) => (c.id === chatId ? { ...c, ...patch, updatedAt: now } : c));
    localStorage.setItem('tgai_data_v2_chats', JSON.stringify(allLocal));

    if (user) {
      try {
        await updateChatSession(user.uid, chatId, patch);
      } catch {
        // ignore
      }
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    deleteLocalChat(chatId);
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (activeChat?.id === chatId) {
      setActiveChat(null);
      setMessages([]);
    }
    if (user) {
      try {
        await deleteChatSession(user.uid, chatId);
      } catch {
        // ignore
      }
    }
  };

  const handleToggleFavorite = async (model: HFModelSummary) => {
    const exists = favorites.some((f) => f.modelId === model.id);
    if (exists) {
      const next = favorites.filter((f) => f.modelId !== model.id);
      setFavorites(next);
      saveLocalFavorites(next);
      if (user) {
        try {
          await removeFavorite(user.uid, model.id);
        } catch {
          // ignore
        }
      }
    } else {
      const added: FavoriteModelDoc = {
        id: model.id.replace(/[^a-zA-Z0-9_-]/g, '_'),
        ownerId: user?.uid || 'local',
        modelId: model.id,
        author: model.author,
        task: model.pipelineTag,
        browserTask: model.compatibility.browserTask || undefined,
        browserRunnable: model.compatibility.browserRunnable,
        downloads: model.downloads,
        likes: model.likes,
        license: model.license,
        compatibility: model.compatibility.labelTr,
        recommendedEngine: model.compatibility.browserRunnable ? 'transformers-js' : undefined,
        createdAt: new Date().toISOString(),
      };
      const next = [added, ...favorites];
      setFavorites(next);
      saveLocalFavorites(next);
      if (user) {
        try {
          await addFavorite(user.uid, {
            modelId: model.id,
            author: model.author,
            task: model.pipelineTag,
            downloads: model.downloads,
            likes: model.likes,
            license: model.license,
            compatibility: model.compatibility.labelTr,
            recommendedEngine: added.recommendedEngine,
          });
        } catch {
          // ignore
        }
      }
    }
  };

  const handleRemoveFavorite = async (modelId: string) => {
    const next = favorites.filter((f) => f.modelId !== modelId);
    setFavorites(next);
    saveLocalFavorites(next);
    if (user) {
      try {
        await removeFavorite(user.uid, modelId);
      } catch {
        // ignore
      }
    }
  };

  const handleUseModelInChat = (modelId: string) => {
    setPreferredModelId(modelId);
    setSection('chat');
    setMobileMenuOpen(false);
  };

  const handleOpenInTool = (modelId: string, browserTask: string) => {
    if (browserTask === 'text-generation') {
      handleUseModelInChat(modelId);
      return;
    }
    if (browserTask === 'object-detection' || browserTask === 'image-classification') {
      setImageInitialModelId(modelId);
      setSection('image');
      setMobileMenuOpen(false);
      return;
    }
    if (browserTask === 'automatic-speech-recognition') {
      setAudioInitialModelId(modelId);
      setSection('audio');
      setMobileMenuOpen(false);
      return;
    }
    if (
      browserTask === 'feature-extraction' ||
      browserTask === 'summarization' ||
      browserTask === 'translation' ||
      browserTask === 'text-classification'
    ) {
      setToolInitialMode(browserTask);
      setToolInitialModelId(modelId);
      setSection('tools');
      setMobileMenuOpen(false);
      return;
    }
    setSection('models');
    setMobileMenuOpen(false);
  };

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === section)?.label || 'TG AI';

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#0B1120] text-[#0F172A] dark:text-[#F1F5F9]">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Navigation Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-[248px] shrink-0 flex flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <button
            onClick={() => {
              setSection('dashboard');
              setMobileMenuOpen(false);
            }}
            className="font-display text-lg font-semibold tracking-tight whitespace-nowrap"
          >
            TG AI
          </button>
          <button
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Menüyü kapat"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  if (item.id === 'chat') {
                    handleNewChat();
                  } else {
                    setSection(item.id);
                    setMobileMenuOpen(false);
                  }
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-md transition-colors whitespace-nowrap min-h-[38px] ${
                  active
                    ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400 font-medium'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
          {user ? (
            <>
              <div className="px-2 truncate text-slate-500" title={user.email || ''}>
                {user.email || 'Bulut bağlı'}
              </div>
              <button
                onClick={() => void handleSignOutOptional()}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <LogOut className="w-4 h-4" />
                <span>Bulut Bağlantısını Kes</span>
              </button>
            </>
          ) : (
            <button
              onClick={() => void handleSignInOptional()}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title="İsteğe bağlı: sohbetleri Google hesabınızla eşitleyin"
            >
              <Cloud className="w-4 h-4" />
              <span>Bulut Eşitle (İsteğe bağlı)</span>
            </button>
          )}
          {authError && <div className="px-2 text-[11px] text-rose-500">{authError}</div>}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0B1120]/95 backdrop-blur">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[40px] min-w-[40px] flex items-center justify-center"
              aria-label="Menüyü aç"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="font-display font-semibold text-sm sm:text-base truncate whitespace-nowrap">
              {activeNavLabel}
            </span>
          </div>

          <button
            onClick={() => void handleToggleTheme()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 min-h-[36px]"
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isDark ? 'Açık Tema' : 'Koyu Tema'}</span>
          </button>
        </header>

        <main className="flex-1 min-w-0">
          {section === 'dashboard' && (
            <DashboardView
              capabilities={capabilities}
              chats={chats}
              favorites={favorites}
              onNavigate={setSection}
              onOpenChat={(c) => void handleOpenChat(c)}
            />
          )}

          {section === 'chat' && (
            <ChatView
              isDark={isDark}
              settings={settings}
              capabilities={capabilities}
              activeChat={activeChat}
              messages={messages}
              preferredModelId={preferredModelId}
              onModelChange={setPreferredModelId}
              onCreateChatIfNeeded={handleCreateChatIfNeeded}
              onPersistMessage={handlePersistMessage}
              onUpdateChatMeta={handleUpdateChatMeta}
              onMessagesChange={setMessages}
              onReplaceAllMessages={handleReplaceAllMessages}
            />
          )}

          {section === 'history' && (
            <HistoryView
              chats={chats}
              onOpenChat={(c) => void handleOpenChat(c)}
              onRenameChat={(id, title) => handleUpdateChatMeta(id, { title })}
              onDeleteChat={handleDeleteChat}
              onNewChat={handleNewChat}
            />
          )}

          {section === 'catalog' && (
            <ModelCatalogView
              favorites={favorites}
              capabilities={capabilities}
              computePreference={settings.computePreference || 'auto'}
              onToggleFavorite={handleToggleFavorite}
              onUseModelInChat={handleUseModelInChat}
              onOpenInTool={handleOpenInTool}
            />
          )}

          {section === 'models' && (
            <MyModelsView
              capabilities={capabilities}
              computePreference={settings.computePreference || 'auto'}
              onUseModelInChat={handleUseModelInChat}
              onGoToCatalog={() => setSection('catalog')}
            />
          )}

          {section === 'tools' && (
            <ModelToolsView
              capabilities={capabilities}
              initialMode={toolInitialMode}
              initialModelId={toolInitialModelId}
            />
          )}

          {section === 'coding' && (
            <CodingCenterView
              isDark={isDark}
              settings={settings}
              capabilities={capabilities}
            />
          )}

          {section === 'image' && (
            <ImageStudioView
              settings={settings}
              capabilities={capabilities}
              initialModelId={imageInitialModelId}
            />
          )}

          {section === 'audio' && (
            <AudioStudioView
              settings={settings}
              capabilities={capabilities}
              initialModelId={audioInitialModelId}
            />
          )}

          {section === 'video' && (
            <VideoStudioView
              settings={settings}
              capabilities={capabilities}
            />
          )}

          {section === 'files' && (
            <FilesView storage={storage} onRefreshStorage={refreshStorage} />
          )}

          {section === 'favorites' && (
            <FavoritesView
              favorites={favorites}
              onRemove={handleRemoveFavorite}
              onUseModel={(modelId, _engineId, browserTask) => {
                if (browserTask && browserTask !== 'text-generation') {
                  handleOpenInTool(modelId, browserTask);
                } else {
                  handleUseModelInChat(modelId);
                }
              }}
              onGoToCatalog={() => setSection('catalog')}
            />
          )}

          {section === 'settings' && (
            <SettingsView
              settings={settings}
              capabilities={capabilities}
              userEmail={user?.email}
              onSave={handleSaveSettings}
              onSignInOptional={handleSignInOptional}
              onSignOutOptional={handleSignOutOptional}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TGAIStudio />
    </ErrorBoundary>
  );
}
