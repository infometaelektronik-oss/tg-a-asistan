import type {
  ChatMessageDoc,
  ChatSessionDoc,
  CodeFileDoc,
  CodeProjectDoc,
  FavoriteModelDoc,
  MediaJobDoc,
  UserSettingsData,
} from '../types/tgai.ts';

// Strictly separated from browser Cache API ("transformers-cache") model weights!
const PREFIX = 'tgai_data_v2_';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors gracefully
  }
}

export const DEFAULT_LOCAL_SETTINGS = (ownerId = 'local'): UserSettingsData => ({
  ownerId,
  theme: 'dark',
  computePreference: 'auto',
  autoRouting: true,
  allowPaidApis: false,
  allowPaidGpu: false,
  allowGeminiFallback: false,
  allowHfRouter: false,
  defaultSystemPrompt:
    'Sen TG AI kişisel yapay zekâ asistanısın. Tüm yanıtlarını yalnızca Türkçe yaz. İngilizce düşünme metni veya iç analiz paylaşma; doğrudan net, yardımcı Türkçe yanıt ver.',
  defaultChatModel: '',
  defaultCodeModel: '',
  defaultImageModel: '',
  defaultAudioModel: '',
  defaultVideoModel: '',
  storageQuotaMb: 4096,
});

// --- Settings ---
export function getLocalSettings(): UserSettingsData {
  const saved = readJson<Partial<UserSettingsData>>('settings', {});
  return { ...DEFAULT_LOCAL_SETTINGS('local'), ...saved };
}

export function setLocalSettings(settings: UserSettingsData): void {
  writeJson('settings', settings);
}

// --- Chats & Messages ---
export function getLocalChats(): ChatSessionDoc[] {
  const list = readJson<ChatSessionDoc[]>('chats', []);
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function saveLocalChats(chats: ChatSessionDoc[]): void {
  writeJson('chats', chats);
}

export function createLocalChat(params: {
  id: string;
  title: string;
  modelId: string;
  engineId: string;
  systemPrompt?: string;
}): ChatSessionDoc {
  const now = new Date().toISOString();
  const chat: ChatSessionDoc = {
    id: params.id,
    ownerId: 'local',
    title: params.title.slice(0, 160) || 'Yeni Sohbet',
    modelId: params.modelId,
    engineId: params.engineId,
    systemPrompt: params.systemPrompt || '',
    messageCount: 0,
    lastMessagePreview: '',
    createdAt: now,
    updatedAt: now,
  };
  saveLocalChats([chat, ...getLocalChats().filter((c) => c.id !== chat.id)]);
  return chat;
}

export function updateLocalChat(
  chatId: string,
  patch: Partial<Pick<ChatSessionDoc, 'title' | 'modelId' | 'engineId' | 'systemPrompt' | 'messageCount' | 'lastMessagePreview'>>,
): void {
  const now = new Date().toISOString();
  const next = getLocalChats().map((c) => (c.id === chatId ? { ...c, ...patch, updatedAt: now } : c));
  saveLocalChats(next);
}

export function deleteLocalChat(chatId: string): void {
  saveLocalChats(getLocalChats().filter((c) => c.id !== chatId));
  localStorage.removeItem(`${PREFIX}msgs_${chatId}`);
}

export function getLocalMessages(chatId: string): ChatMessageDoc[] {
  return readJson<ChatMessageDoc[]>(`msgs_${chatId}`, []);
}

export function saveLocalMessages(chatId: string, messages: ChatMessageDoc[]): void {
  writeJson(`msgs_${chatId}`, messages);
}

// --- Favorites ---
export function getLocalFavorites(): FavoriteModelDoc[] {
  return readJson<FavoriteModelDoc[]>('favorites', []);
}

export function saveLocalFavorites(list: FavoriteModelDoc[]): void {
  writeJson('favorites', list);
}

// --- Code Projects & Files ---
export function getLocalCodeProjects(): CodeProjectDoc[] {
  return readJson<CodeProjectDoc[]>('code_projects', []);
}

export function saveLocalCodeProjects(list: CodeProjectDoc[]): void {
  writeJson('code_projects', list);
}

export function getLocalCodeFiles(projectId: string): CodeFileDoc[] {
  return readJson<CodeFileDoc[]>(`code_files_${projectId}`, []);
}

export function saveLocalCodeFiles(projectId: string, list: CodeFileDoc[]): void {
  writeJson(`code_files_${projectId}`, list);
}

// --- Media Jobs ---
export function getLocalMediaJobs(kind?: 'image' | 'audio' | 'video'): MediaJobDoc[] {
  const all = readJson<MediaJobDoc[]>('media_jobs', []);
  return kind ? all.filter((j) => j.kind === kind) : all;
}

export function addLocalMediaJob(job: Omit<MediaJobDoc, 'ownerId' | 'createdAt'>): MediaJobDoc {
  const full: MediaJobDoc = {
    ...job,
    ownerId: 'local',
    createdAt: new Date().toISOString(),
  };
  const all = [full, ...getLocalMediaJobs()].slice(0, 80);
  writeJson('media_jobs', all);
  return full;
}
