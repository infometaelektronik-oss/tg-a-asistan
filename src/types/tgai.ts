export type NavSection =
  | 'dashboard'
  | 'chat'
  | 'history'
  | 'catalog'
  | 'models'
  | 'coding'
  | 'tools'
  | 'image'
  | 'audio'
  | 'video'
  | 'files'
  | 'favorites'
  | 'settings';

export type TaskCategory =
  | 'all'
  | 'browser-ready'
  | 'chat'
  | 'coding'
  | 'reasoning'
  | 'math'
  | 'summarization'
  | 'translation'
  | 'classification'
  | 'embedding'
  | 'image-generation'
  | 'image-understanding'
  | 'object-detection'
  | 'speech-recognition'
  | 'text-to-speech'
  | 'audio-processing'
  | 'video-processing'
  | 'document-analysis'
  | 'ocr'
  | 'multimodal'
  | 'uncensored'
  | 'less-restrictive'
  | 'roleplay'
  | 'instruct';

export type BrowserTask =
  | 'text-generation'
  | 'summarization'
  | 'translation'
  | 'text-classification'
  | 'feature-extraction'
  | 'object-detection'
  | 'automatic-speech-recognition'
  | 'image-classification'
  | 'zero-shot-image-classification';

export type LocalModelStatus =
  | 'catalog'
  | 'runnable'
  | 'not_downloaded'
  | 'downloading'
  | 'paused'
  | 'downloaded'
  | 'loading'
  | 'ready'
  | 'running'
  | 'oom'
  | 'unsupported'
  | 'error';

export type EngineId = 'transformers-js' | 'webgpu' | 'wasm' | 'hf-inference' | 'hf-router' | 'gemini';

export type EngineStatus =
  | 'ready'
  | 'offline'
  | 'unconfigured'
  | 'approval_required'
  | 'quota_limited'
  | 'payment_required'
  | 'error';

export type CompatibilityLevel =
  | 'browser_runnable'
  | 'hosted_live'
  | 'cpu_compatible'
  | 'gpu_required'
  | 'partial'
  | 'catalog_only';

export type StorageBackendMode = 'gcs' | 'temp_cache';

export type ComputePreference = 'auto' | 'webgpu' | 'wasm';

export interface HFProviderEntry {
  provider: string;
  providerId: string;
  status: string;
  task: string;
  latencyMs: number | null;
}

export interface HFFileEntry {
  rfilename: string;
  size: number;
  format: string;
}

export interface ModelFilePlanItem {
  path: string;
  size: number;
  url: string;
  kind: 'config' | 'tokenizer' | 'weights' | 'external_data' | 'other';
  large: boolean;
}

export interface ModelDownloadPlan {
  modelId: string;
  task: BrowserTask | null;
  pipelineTag: string;
  architecture: string | null;
  selectedDtype: 'q4f16' | 'q4' | 'q8' | 'fp16' | 'fp32' | 'int8' | 'uint8' | 'bnb4';
  availableDtypes: Array<{ dtype: string; weightBytes: number; files: string[] }>;
  files: ModelFilePlanItem[];
  totalBytes: number;
  largestFileBytes: number;
  estimatedPeakRamMb: number;
  hasExternalData: boolean;
  gated: boolean;
  compatible: boolean;
  incompatibilityReasonTr: string | null;
  warningTr: string | null;
  sizeTier: 'small' | 'medium' | 'large' | 'very_large';
}

export interface PreFlightReport {
  canDownload: boolean;
  canLoadLikely: boolean;
  requiredBytes: number;
  availableStorageBytes: number | null;
  storageUsageBytes: number | null;
  estimatedPeakRamMb: number;
  deviceMemoryGb: number | null;
  maxWebGpuBufferBytes: number | null;
  blockers: string[];
  warnings: string[];
}

export interface UncensoredAssessment {
  claimed: boolean;
  verifiedFromCard: boolean;
  subCategory: 'uncensored' | 'less-restrictive' | 'instruct' | 'roleplay' | 'coding-tech';
  categoryTr: string;
  noteTr: string;
}

export interface ModelCompatibility {
  level: CompatibilityLevel;
  labelTr: string;
  estimatedRamGb: number | null;
  estimatedVramGb: number | null;
  formats: string[];
  parameterCountLabel: string | null;
  architecture: string | null;
  supportedTasks: string[];
  compatibleEngines: EngineId[];
  recommendedEngine: EngineId | null;
  requiresGpu: boolean;
  hasLiveProvider: boolean;
  browserRunnable: boolean;
  browserTask: BrowserTask | null;
  browserReasonTr: string;
  hasOnnx: boolean;
  hasTransformersJsTag: boolean;
  recommendedDtype: 'q4' | 'q8' | 'fp16' | 'fp32';
  uncensoredAssessment?: UncensoredAssessment;
  reasonTr: string;
}

export interface HFModelSummary {
  id: string;
  author: string;
  name: string;
  description: string;
  pipelineTag: string;
  tags: string[];
  downloads: number;
  likes: number;
  lastModified: string;
  createdAt?: string;
  license: string;
  gated: boolean;
  private: boolean;
  repoUrl: string;
  libraryName: string;
  providers: HFProviderEntry[];
  compatibility: ModelCompatibility;
  files?: HFFileEntry[];
  totalSizeBytes?: number;
}

export interface CachedModelRecord {
  modelId: string;
  task: BrowserTask;
  pipelineTag: string;
  sizeBytes: number;
  downloadedBytes?: number;
  totalBytes?: number;
  isComplete?: boolean;
  dtype: string;
  device: 'webgpu' | 'wasm';
  downloadedAt: string;
  lastUsedAt: string;
  storageSource?: 'idb_chunks' | 'cache_api';
}

export interface DeviceCapabilities {
  hasWebGPU: boolean;
  gpuName: string | null;
  maxBufferSizeBytes: number | null;
  maxStorageBufferBindingSizeBytes: number | null;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  storageQuotaBytes: number | null;
  storageUsageBytes: number | null;
  crossOriginIsolated: boolean;
  online: boolean;
}

export interface EngineInfo {
  id: EngineId;
  name: string;
  description: string;
  kind: 'huggingface_hosted' | 'optional_cloud' | 'browser_local';
  isPaidPotential: boolean;
  requiresApproval: boolean;
  approved: boolean;
  configured: boolean;
  endpointUrl: string | null;
  status: EngineStatus;
  statusLabelTr: string;
  hardware: 'cloud' | 'browser' | 'none';
  supportedTasks: string[];
  availableModels: string[];
  accountLabel?: string | null;
  quotaNote: string;
  errorMessage: string | null;
  checkedAt: string;
}

export interface StorageInfo {
  mode: StorageBackendMode;
  labelTr: string;
  persistent: boolean;
  bucketName: string | null;
  usedBytes: number;
  quotaBytes: number;
  fileCount: number;
  warningTr: string | null;
}

export interface DownloadJob {
  id: string;
  modelId: string;
  filename: string;
  url: string;
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'cancelled' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  supportsRange: boolean;
  storageMode: StorageBackendMode;
  gcsUri: string | null;
  localPath: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredFileItem {
  id: string;
  name: string;
  category: 'model' | 'upload' | 'image' | 'audio' | 'video' | 'export';
  mimeType: string;
  sizeBytes: number;
  storageMode: StorageBackendMode;
  persistent: boolean;
  gcsUri: string | null;
  downloadUrl: string;
  createdAt: string;
}

export interface UserSettingsData {
  ownerId: string;
  theme: 'dark' | 'light';
  computePreference: ComputePreference;
  autoRouting: boolean;
  allowPaidApis: boolean;
  allowPaidGpu: boolean;
  allowGeminiFallback: boolean;
  allowHfRouter: boolean;
  defaultSystemPrompt: string;
  defaultChatModel: string;
  defaultCodeModel: string;
  defaultImageModel: string;
  defaultAudioModel: string;
  defaultVideoModel: string;
  storageQuotaMb: number;
}

export interface ChatMessageDoc {
  id: string;
  ownerId: string;
  chatId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  modelId?: string;
  engineId?: string;
  provider?: string;
  hardware?: string;
  latencyMs?: number;
  tokensPerSec?: number;
  fallbackNote?: string;
  errorMessage?: string;
  createdAt: string;
}

export interface ChatSessionDoc {
  id: string;
  ownerId: string;
  title: string;
  modelId: string;
  engineId: string;
  systemPrompt?: string;
  messageCount: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FavoriteModelDoc {
  id: string;
  ownerId: string;
  modelId: string;
  author?: string;
  task?: string;
  browserTask?: string;
  browserRunnable?: boolean;
  downloads?: number;
  likes?: number;
  license?: string;
  compatibility?: string;
  recommendedEngine?: string;
  createdAt: string;
}

export interface CodeProjectDoc {
  id: string;
  ownerId: string;
  name: string;
  language: string;
  description?: string;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CodeFileDoc {
  id: string;
  ownerId: string;
  projectId: string;
  path: string;
  language: string;
  content: string;
  updatedAt: string;
}

export interface MediaJobDoc {
  id: string;
  ownerId: string;
  kind: 'image' | 'audio' | 'video';
  operation: string;
  prompt?: string;
  modelId?: string;
  engineId?: string;
  status: 'completed' | 'error' | 'unavailable';
  resultText?: string;
  fileId?: string;
  fileName?: string;
  mimeType?: string;
  storageBackend?: string;
  latencyMs?: number;
  errorMessage?: string;
  createdAt: string;
}

export interface RouteDecision {
  task: string;
  requestedModelId: string | null;
  selectedModelId: string | null;
  selectedEngineId: EngineId | null;
  selectedEngineName: string;
  selectedProvider?: string | null;
  hardware: 'cloud' | 'browser' | 'none';
  status: EngineStatus;
  fallbackUsed: boolean;
  fallbackReasonTr: string | null;
  alternatives: Array<{
    modelId: string;
    engineId: EngineId;
    engineName: string;
    provider?: string;
    noteTr: string;
  }>;
  errorTr: string | null;
}
