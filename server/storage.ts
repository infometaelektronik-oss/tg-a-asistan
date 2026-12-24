import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { Storage } from '@google-cloud/storage';
import type { StorageBackendMode, StorageInfo, StoredFileItem } from '../src/types/tgai.ts';
import { logStructured, resolveSafePath, sanitizeFilename } from './security.ts';

const TEMP_ROOT = path.join(os.tmpdir(), 'tg-ai-workspace');
const FILES_DIR = path.join(TEMP_ROOT, 'files');
const PARTIAL_DIR = path.join(TEMP_ROOT, 'partial');
const INDEX_PATH = path.join(TEMP_ROOT, 'index.json');

interface StoredRecord {
  id: string;
  name: string;
  category: StoredFileItem['category'];
  mimeType: string;
  sizeBytes: number;
  storageMode: StorageBackendMode;
  gcsObjectName: string | null;
  localPath: string | null;
  createdAt: string;
}

class StorageManager {
  private records = new Map<string, StoredRecord>();
  private gcsClient: Storage | null = null;
  private bucketName: string | null = null;
  private gcsReady = false;
  private gcsWarning: string | null = null;
  private quotaBytes: number;

  constructor() {
    this.quotaBytes = Number(process.env.MAX_STORAGE_BYTES || 2 * 1024 * 1024 * 1024);
    this.ensureDirs();
    this.loadIndex();
    void this.initGcs();
  }

  private ensureDirs() {
    for (const dir of [TEMP_ROOT, FILES_DIR, PARTIAL_DIR]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
  }

  private loadIndex() {
    try {
      if (!fs.existsSync(INDEX_PATH)) return;
      const raw = fs.readFileSync(INDEX_PATH, 'utf-8');
      const list = JSON.parse(raw) as StoredRecord[];
      for (const item of list) {
        if (item.storageMode === 'temp_cache' && item.localPath && !fs.existsSync(item.localPath)) {
          continue;
        }
        this.records.set(item.id, item);
      }
    } catch {
      // Ignore corrupt temp index on fresh container start
    }
  }

  private saveIndex() {
    try {
      const list = Array.from(this.records.values());
      fs.writeFileSync(INDEX_PATH, JSON.stringify(list, null, 2), 'utf-8');
    } catch (err) {
      logStructured('warn', 'storage_index_save_failed', { error: String(err) });
    }
  }

  async initGcs(): Promise<void> {
    const bucket = (process.env.GCS_BUCKET || '').trim();
    if (!bucket) {
      this.bucketName = null;
      this.gcsReady = false;
      this.gcsWarning =
        'Dosyalar geçici oturum belleğinde tutulur; sunucu yeniden başladığında temizlenebilir.';
      return;
    }
    try {
      const storage = new Storage();
      const [exists] = await storage.bucket(bucket).exists();
      if (!exists) {
        this.gcsClient = null;
        this.bucketName = bucket;
        this.gcsReady = false;
        this.gcsWarning = `GCS bucket (${bucket}) bulunamadı veya erişim izni yok. Geçici oturum önbelleği (/tmp) kullanılıyor.`;
        return;
      }
      this.gcsClient = storage;
      this.bucketName = bucket;
      this.gcsReady = true;
      this.gcsWarning = null;
      logStructured('info', 'gcs_connected', { bucket });
    } catch (err) {
      this.gcsClient = null;
      this.bucketName = bucket;
      this.gcsReady = false;
      this.gcsWarning = `GCS bağlantı hatası: ${err instanceof Error ? err.message : String(err)}. Geçici oturum önbelleği kullanılıyor.`;
    }
  }

  getMode(): StorageBackendMode {
    return this.gcsReady && this.gcsClient && this.bucketName ? 'gcs' : 'temp_cache';
  }

  getTempDir(): string {
    this.ensureDirs();
    return FILES_DIR;
  }

  getPartialDir(): string {
    this.ensureDirs();
    return PARTIAL_DIR;
  }

  setQuotaBytes(bytes: number) {
    if (Number.isFinite(bytes) && bytes >= 64 * 1024 * 1024) {
      this.quotaBytes = Math.min(bytes, 100 * 1024 * 1024 * 1024);
    }
  }

  getUsedBytes(): number {
    let total = 0;
    for (const rec of this.records.values()) {
      total += rec.sizeBytes || 0;
    }
    return total;
  }

  getQuotaBytes(): number {
    return this.quotaBytes;
  }

  hasCapacity(additionalBytes: number): boolean {
    if (this.getMode() === 'gcs') return true;
    return this.getUsedBytes() + additionalBytes <= this.quotaBytes;
  }

  async getInfo(): Promise<StorageInfo> {
    const mode = this.getMode();
    return {
      mode,
      labelTr: mode === 'gcs' ? `Google Cloud Storage (${this.bucketName})` : 'Geçici Oturum Önbelleği (/tmp)',
      persistent: mode === 'gcs',
      bucketName: this.bucketName,
      usedBytes: this.getUsedBytes(),
      quotaBytes: this.quotaBytes,
      fileCount: this.records.size,
      warningTr: this.gcsWarning,
    };
  }

  async saveBuffer(params: {
    name: string;
    category: StoredFileItem['category'];
    mimeType: string;
    buffer: Buffer;
  }): Promise<StoredFileItem> {
    const id = crypto.randomUUID();
    const safeName = sanitizeFilename(params.name);
    const sizeBytes = params.buffer.length;
    if (!this.hasCapacity(sizeBytes)) {
      throw new Error('Depolama kotası aşıldı. Önce eski dosyaları temizleyin veya kotayı artırın.');
    }

    const mode = this.getMode();
    let gcsObjectName: string | null = null;
    let localPath: string | null = null;

    if (mode === 'gcs' && this.gcsClient && this.bucketName) {
      gcsObjectName = `tg-ai/${params.category}/${id}_${safeName}`;
      await this.gcsClient.bucket(this.bucketName).file(gcsObjectName).save(params.buffer, {
        contentType: params.mimeType,
        resumable: sizeBytes > 5 * 1024 * 1024,
      });
    } else {
      const target = resolveSafePath(FILES_DIR, `${id}_${safeName}`);
      if (!target) throw new Error('Geçersiz dosya yolu.');
      fs.writeFileSync(target, params.buffer);
      localPath = target;
    }

    const rec: StoredRecord = {
      id,
      name: safeName,
      category: params.category,
      mimeType: params.mimeType,
      sizeBytes,
      storageMode: mode,
      gcsObjectName,
      localPath,
      createdAt: new Date().toISOString(),
    };
    this.records.set(id, rec);
    this.saveIndex();
    return this.toPublicItem(rec);
  }

  async commitLocalFile(params: {
    name: string;
    category: StoredFileItem['category'];
    mimeType: string;
    tempFilePath: string;
  }): Promise<StoredFileItem> {
    const stat = fs.statSync(params.tempFilePath);
    const id = crypto.randomUUID();
    const safeName = sanitizeFilename(params.name);
    const mode = this.getMode();
    let gcsObjectName: string | null = null;
    let localPath: string | null = null;

    if (mode === 'gcs' && this.gcsClient && this.bucketName) {
      gcsObjectName = `tg-ai/${params.category}/${id}_${safeName}`;
      await this.gcsClient.bucket(this.bucketName).upload(params.tempFilePath, {
        destination: gcsObjectName,
        contentType: params.mimeType,
        resumable: stat.size > 5 * 1024 * 1024,
      });
      // Remove temporary buffer immediately after GCS commit
      try {
        fs.unlinkSync(params.tempFilePath);
      } catch {
        // ignore
      }
    } else {
      const target = resolveSafePath(FILES_DIR, `${id}_${safeName}`);
      if (!target) throw new Error('Geçersiz dosya yolu.');
      fs.renameSync(params.tempFilePath, target);
      localPath = target;
    }

    const rec: StoredRecord = {
      id,
      name: safeName,
      category: params.category,
      mimeType: params.mimeType,
      sizeBytes: stat.size,
      storageMode: mode,
      gcsObjectName,
      localPath,
      createdAt: new Date().toISOString(),
    };
    this.records.set(id, rec);
    this.saveIndex();
    return this.toPublicItem(rec);
  }

  listFiles(category?: StoredFileItem['category']): StoredFileItem[] {
    const items = Array.from(this.records.values())
      .filter((r) => !category || r.category === category)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return items.map((r) => this.toPublicItem(r));
  }

  getRecord(id: string): StoredRecord | undefined {
    return this.records.get(id);
  }

  openReadStream(id: string): { stream: NodeJS.ReadableStream; record: StoredRecord } | null {
    const rec = this.records.get(id);
    if (!rec) return null;
    if (rec.storageMode === 'gcs' && rec.gcsObjectName && this.gcsClient && this.bucketName) {
      const stream = this.gcsClient.bucket(this.bucketName).file(rec.gcsObjectName).createReadStream();
      return { stream, record: rec };
    }
    if (rec.localPath && fs.existsSync(rec.localPath)) {
      return { stream: fs.createReadStream(rec.localPath), record: rec };
    }
    return null;
  }

  async readBuffer(id: string): Promise<{ buffer: Buffer; record: StoredRecord } | null> {
    const rec = this.records.get(id);
    if (!rec) return null;
    if (rec.storageMode === 'gcs' && rec.gcsObjectName && this.gcsClient && this.bucketName) {
      const [buffer] = await this.gcsClient.bucket(this.bucketName).file(rec.gcsObjectName).download();
      return { buffer, record: rec };
    }
    if (rec.localPath && fs.existsSync(rec.localPath)) {
      return { buffer: fs.readFileSync(rec.localPath), record: rec };
    }
    return null;
  }

  async deleteFile(id: string): Promise<boolean> {
    const rec = this.records.get(id);
    if (!rec) return false;
    try {
      if (rec.storageMode === 'gcs' && rec.gcsObjectName && this.gcsClient && this.bucketName) {
        await this.gcsClient.bucket(this.bucketName).file(rec.gcsObjectName).delete({ ignoreNotFound: true });
      }
      if (rec.localPath && fs.existsSync(rec.localPath)) {
        fs.unlinkSync(rec.localPath);
      }
    } catch (err) {
      logStructured('warn', 'storage_delete_failed', { id, error: String(err) });
    }
    this.records.delete(id);
    this.saveIndex();
    return true;
  }

  private toPublicItem(rec: StoredRecord): StoredFileItem {
    return {
      id: rec.id,
      name: rec.name,
      category: rec.category,
      mimeType: rec.mimeType,
      sizeBytes: rec.sizeBytes,
      storageMode: rec.storageMode,
      persistent: rec.storageMode === 'gcs',
      gcsUri: rec.gcsObjectName && this.bucketName ? `gs://${this.bucketName}/${rec.gcsObjectName}` : null,
      downloadUrl: `/api/files/${encodeURIComponent(rec.id)}/download`,
      createdAt: rec.createdAt,
    };
  }
}

export const storageManager = new StorageManager();
