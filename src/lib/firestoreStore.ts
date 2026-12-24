import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, makeSafeId, OperationType } from './firebase.ts';
import type {
  ChatMessageDoc,
  ChatSessionDoc,
  CodeFileDoc,
  CodeProjectDoc,
  FavoriteModelDoc,
  MediaJobDoc,
  UserSettingsData,
} from '../types/tgai.ts';

export const DEFAULT_SETTINGS = (ownerId: string): UserSettingsData => ({
  ownerId,
  theme: 'dark',
  computePreference: 'auto',
  autoRouting: true,
  allowPaidApis: false,
  allowPaidGpu: false,
  allowGeminiFallback: false,
  allowHfRouter: false,
  defaultSystemPrompt: 'Sen TG AI kişisel mühendislik asistanısın. Türkçe, net ve teknik açıdan doğru yanıt ver.',
  defaultChatModel: '',
  defaultCodeModel: '',
  defaultImageModel: '',
  defaultAudioModel: '',
  defaultVideoModel: '',
  storageQuotaMb: 2048,
});

function tsToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

// --- Settings ---
export async function loadUserSettings(uid: string): Promise<UserSettingsData | null> {
  const path = `users/${uid}/settings/main`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'main'));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      ...DEFAULT_SETTINGS(uid),
      ...data,
      ownerId: uid,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveUserSettings(uid: string, settings: UserSettingsData): Promise<void> {
  const path = `users/${uid}/settings/main`;
  const ref = doc(db, 'users', uid, 'settings', 'main');
  try {
    const existing = await getDoc(ref);
    const clean = {
      ownerId: uid,
      theme: settings.theme,
      computePreference: settings.computePreference || 'auto',
      autoRouting: Boolean(settings.autoRouting),
      allowPaidApis: Boolean(settings.allowPaidApis),
      allowPaidGpu: Boolean(settings.allowPaidGpu),
      allowGeminiFallback: Boolean(settings.allowGeminiFallback),
      allowHfRouter: Boolean(settings.allowHfRouter),
      defaultSystemPrompt: (settings.defaultSystemPrompt || '').slice(0, 4000),
      defaultChatModel: (settings.defaultChatModel || '').slice(0, 200),
      defaultCodeModel: (settings.defaultCodeModel || '').slice(0, 200),
      defaultImageModel: (settings.defaultImageModel || '').slice(0, 200),
      defaultAudioModel: (settings.defaultAudioModel || '').slice(0, 200),
      defaultVideoModel: (settings.defaultVideoModel || '').slice(0, 200),
      storageQuotaMb: Math.max(64, Number(settings.storageQuotaMb || 2048)),
      updatedAt: serverTimestamp(),
    };
    if (!existing.exists()) {
      await setDoc(ref, { ...clean, createdAt: serverTimestamp() });
    } else {
      await updateDoc(ref, clean);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// --- Chats & Messages ---
export async function listChats(uid: string): Promise<ChatSessionDoc[]> {
  const path = `users/${uid}/chats`;
  try {
    const q = query(
      collection(db, 'users', uid, 'chats'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(50),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        title: String(data.title || 'Yeni Sohbet'),
        modelId: String(data.modelId || ''),
        engineId: String(data.engineId || ''),
        systemPrompt: data.systemPrompt ? String(data.systemPrompt) : '',
        messageCount: Number(data.messageCount || 0),
        lastMessagePreview: data.lastMessagePreview ? String(data.lastMessagePreview) : '',
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createChatSession(uid: string, params: {
  id: string;
  title: string;
  modelId: string;
  engineId: string;
  systemPrompt?: string;
}): Promise<ChatSessionDoc> {
  const safeId = makeSafeId(params.id);
  const path = `users/${uid}/chats/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'chats', safeId), {
      ownerId: uid,
      title: params.title.slice(0, 160) || 'Yeni Sohbet',
      modelId: params.modelId.slice(0, 200),
      engineId: params.engineId.slice(0, 80),
      systemPrompt: (params.systemPrompt || '').slice(0, 4000),
      messageCount: 0,
      lastMessagePreview: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const now = new Date().toISOString();
    return {
      id: safeId,
      ownerId: uid,
      title: params.title,
      modelId: params.modelId,
      engineId: params.engineId,
      systemPrompt: params.systemPrompt || '',
      messageCount: 0,
      lastMessagePreview: '',
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateChatSession(uid: string, chatId: string, patch: {
  title?: string;
  modelId?: string;
  engineId?: string;
  systemPrompt?: string;
  messageCount?: number;
  lastMessagePreview?: string;
}): Promise<void> {
  const safeId = makeSafeId(chatId);
  const path = `users/${uid}/chats/${safeId}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (patch.title !== undefined) payload.title = patch.title.slice(0, 160) || 'Sohbet';
    if (patch.modelId !== undefined) payload.modelId = patch.modelId.slice(0, 200);
    if (patch.engineId !== undefined) payload.engineId = patch.engineId.slice(0, 80);
    if (patch.systemPrompt !== undefined) payload.systemPrompt = patch.systemPrompt.slice(0, 4000);
    if (patch.messageCount !== undefined) payload.messageCount = Math.max(0, patch.messageCount);
    if (patch.lastMessagePreview !== undefined) payload.lastMessagePreview = patch.lastMessagePreview.slice(0, 240);
    await updateDoc(doc(db, 'users', uid, 'chats', safeId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteChatSession(uid: string, chatId: string): Promise<void> {
  const safeId = makeSafeId(chatId);
  const path = `users/${uid}/chats/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'chats', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function listChatMessages(uid: string, chatId: string): Promise<ChatMessageDoc[]> {
  const safeChatId = makeSafeId(chatId);
  const path = `users/${uid}/chats/${safeChatId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'chats', safeChatId, 'messages'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'asc'),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        chatId: safeChatId,
        role: (data.role as 'user' | 'assistant' | 'system') || 'user',
        content: String(data.content || ''),
        modelId: data.modelId ? String(data.modelId) : undefined,
        engineId: data.engineId ? String(data.engineId) : undefined,
        hardware: data.hardware ? String(data.hardware) : undefined,
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : undefined,
        fallbackNote: data.fallbackNote ? String(data.fallbackNote) : undefined,
        errorMessage: data.errorMessage ? String(data.errorMessage) : undefined,
        createdAt: tsToIso(data.createdAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function addChatMessage(uid: string, chatId: string, msg: Omit<ChatMessageDoc, 'ownerId' | 'chatId' | 'createdAt'>): Promise<void> {
  const safeChatId = makeSafeId(chatId);
  const safeMsgId = makeSafeId(msg.id);
  const path = `users/${uid}/chats/${safeChatId}/messages/${safeMsgId}`;
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      chatId: safeChatId,
      role: msg.role,
      content: msg.content.slice(0, 50000),
      createdAt: serverTimestamp(),
    };
    if (msg.modelId) payload.modelId = msg.modelId.slice(0, 200);
    if (msg.engineId) payload.engineId = msg.engineId.slice(0, 80);
    if (msg.hardware) payload.hardware = msg.hardware.slice(0, 40);
    if (typeof msg.latencyMs === 'number' && msg.latencyMs >= 0) payload.latencyMs = msg.latencyMs;
    if (msg.fallbackNote) payload.fallbackNote = msg.fallbackNote.slice(0, 400);
    if (msg.errorMessage) payload.errorMessage = msg.errorMessage.slice(0, 600);
    await setDoc(doc(db, 'users', uid, 'chats', safeChatId, 'messages', safeMsgId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

// --- Favorites ---
export async function listFavorites(uid: string): Promise<FavoriteModelDoc[]> {
  const path = `users/${uid}/favorites`;
  try {
    const q = query(
      collection(db, 'users', uid, 'favorites'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: uid,
        modelId: String(data.modelId || ''),
        author: data.author ? String(data.author) : undefined,
        task: data.task ? String(data.task) : undefined,
        downloads: typeof data.downloads === 'number' ? data.downloads : 0,
        likes: typeof data.likes === 'number' ? data.likes : 0,
        license: data.license ? String(data.license) : undefined,
        compatibility: data.compatibility ? String(data.compatibility) : undefined,
        recommendedEngine: data.recommendedEngine ? String(data.recommendedEngine) : undefined,
        createdAt: tsToIso(data.createdAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function addFavorite(uid: string, model: {
  modelId: string;
  author?: string;
  task?: string;
  downloads?: number;
  likes?: number;
  license?: string;
  compatibility?: string;
  recommendedEngine?: string;
}): Promise<FavoriteModelDoc> {
  const favId = makeSafeId(model.modelId);
  const path = `users/${uid}/favorites/${favId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'favorites', favId), {
      ownerId: uid,
      modelId: model.modelId.slice(0, 200),
      author: (model.author || '').slice(0, 120),
      task: (model.task || '').slice(0, 80),
      downloads: Math.max(0, Number(model.downloads || 0)),
      likes: Math.max(0, Number(model.likes || 0)),
      license: (model.license || '').slice(0, 80),
      compatibility: (model.compatibility || '').slice(0, 60),
      recommendedEngine: (model.recommendedEngine || '').slice(0, 80),
      createdAt: serverTimestamp(),
    });
    return {
      id: favId,
      ownerId: uid,
      ...model,
      createdAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function removeFavorite(uid: string, modelId: string): Promise<void> {
  const favId = makeSafeId(modelId);
  const path = `users/${uid}/favorites/${favId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'favorites', favId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// --- Code Projects & Files ---
export async function listCodeProjects(uid: string): Promise<CodeProjectDoc[]> {
  const path = `users/${uid}/codeProjects`;
  try {
    const q = query(
      collection(db, 'users', uid, 'codeProjects'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(50),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: uid,
        name: String(data.name || 'Proje'),
        language: String(data.language || 'typescript'),
        description: data.description ? String(data.description) : '',
        fileCount: Number(data.fileCount || 0),
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createCodeProject(uid: string, params: {
  id: string;
  name: string;
  language: string;
  description?: string;
}): Promise<CodeProjectDoc> {
  const safeId = makeSafeId(params.id);
  const path = `users/${uid}/codeProjects/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'codeProjects', safeId), {
      ownerId: uid,
      name: params.name.slice(0, 120) || 'Yeni Proje',
      language: params.language.slice(0, 40),
      description: (params.description || '').slice(0, 500),
      fileCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const now = new Date().toISOString();
    return {
      id: safeId,
      ownerId: uid,
      name: params.name,
      language: params.language,
      description: params.description || '',
      fileCount: 0,
      createdAt: now,
      updatedAt: now,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function listCodeFiles(uid: string, projectId: string): Promise<CodeFileDoc[]> {
  const safeProjectId = makeSafeId(projectId);
  const path = `users/${uid}/codeProjects/${safeProjectId}/files`;
  try {
    const q = query(
      collection(db, 'users', uid, 'codeProjects', safeProjectId, 'files'),
      where('ownerId', '==', uid),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: uid,
        projectId: safeProjectId,
        path: String(data.path || 'index.ts'),
        language: String(data.language || 'typescript'),
        content: String(data.content || ''),
        updatedAt: tsToIso(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveCodeFile(uid: string, projectId: string, file: {
  id: string;
  path: string;
  language: string;
  content: string;
}): Promise<void> {
  const safeProjectId = makeSafeId(projectId);
  const safeFileId = makeSafeId(file.id);
  const path = `users/${uid}/codeProjects/${safeProjectId}/files/${safeFileId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'codeProjects', safeProjectId, 'files', safeFileId), {
      ownerId: uid,
      projectId: safeProjectId,
      path: file.path.slice(0, 200),
      language: file.language.slice(0, 40),
      content: file.content.slice(0, 120000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateCodeProjectCount(uid: string, projectId: string, fileCount: number): Promise<void> {
  const safeProjectId = makeSafeId(projectId);
  try {
    await updateDoc(doc(db, 'users', uid, 'codeProjects', safeProjectId), {
      fileCount: Math.max(0, fileCount),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/codeProjects/${safeProjectId}`);
  }
}

export async function deleteCodeFile(uid: string, projectId: string, fileId: string): Promise<void> {
  const safeProjectId = makeSafeId(projectId);
  const safeFileId = makeSafeId(fileId);
  try {
    await deleteDoc(doc(db, 'users', uid, 'codeProjects', safeProjectId, 'files', safeFileId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/codeProjects/${safeProjectId}/files/${safeFileId}`);
  }
}

export async function deleteCodeProject(uid: string, projectId: string): Promise<void> {
  const safeProjectId = makeSafeId(projectId);
  try {
    await deleteDoc(doc(db, 'users', uid, 'codeProjects', safeProjectId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/codeProjects/${safeProjectId}`);
  }
}

// --- Media Jobs ---
export async function listMediaJobs(uid: string, kind?: 'image' | 'audio' | 'video'): Promise<MediaJobDoc[]> {
  const path = `users/${uid}/mediaJobs`;
  try {
    const q = query(
      collection(db, 'users', uid, 'mediaJobs'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: uid,
          kind: (data.kind as 'image' | 'audio' | 'video') || 'image',
          operation: String(data.operation || ''),
          prompt: data.prompt ? String(data.prompt) : undefined,
          modelId: data.modelId ? String(data.modelId) : undefined,
          engineId: data.engineId ? String(data.engineId) : undefined,
          status: (data.status as 'completed' | 'error' | 'unavailable') || 'unavailable',
          resultText: data.resultText ? String(data.resultText) : undefined,
          fileId: data.fileId ? String(data.fileId) : undefined,
          fileName: data.fileName ? String(data.fileName) : undefined,
          mimeType: data.mimeType ? String(data.mimeType) : undefined,
          storageBackend: data.storageBackend ? String(data.storageBackend) : undefined,
          latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : undefined,
          errorMessage: data.errorMessage ? String(data.errorMessage) : undefined,
          createdAt: tsToIso(data.createdAt),
        };
      })
      .filter((j) => !kind || j.kind === kind);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function recordMediaJob(uid: string, job: Omit<MediaJobDoc, 'ownerId' | 'createdAt'>): Promise<void> {
  const safeId = makeSafeId(job.id);
  const path = `users/${uid}/mediaJobs/${safeId}`;
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      kind: job.kind,
      operation: job.operation.slice(0, 60),
      status: job.status,
      createdAt: serverTimestamp(),
    };
    if (job.prompt) payload.prompt = job.prompt.slice(0, 4000);
    if (job.modelId) payload.modelId = job.modelId.slice(0, 200);
    if (job.engineId) payload.engineId = job.engineId.slice(0, 80);
    if (job.resultText) payload.resultText = job.resultText.slice(0, 20000);
    if (job.fileId) payload.fileId = job.fileId.slice(0, 200);
    if (job.fileName) payload.fileName = job.fileName.slice(0, 200);
    if (job.mimeType) payload.mimeType = job.mimeType.slice(0, 100);
    if (job.storageBackend) payload.storageBackend = job.storageBackend.slice(0, 40);
    if (typeof job.latencyMs === 'number' && job.latencyMs >= 0) payload.latencyMs = job.latencyMs;
    if (job.errorMessage) payload.errorMessage = job.errorMessage.slice(0, 600);
    await setDoc(doc(db, 'users', uid, 'mediaJobs', safeId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}
