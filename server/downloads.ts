import fs from 'fs';
import crypto from 'crypto';
import type { DownloadJob } from '../src/types/tgai.ts';
import { storageManager } from './storage.ts';
import { buildDownloadUrl } from './huggingface.ts';
import {
  isValidRepoId,
  logStructured,
  resolveSafePath,
  sanitizeFilename,
  validateHuggingFaceDownloadUrl,
} from './security.ts';

interface InternalJob extends DownloadJob {
  abortController?: AbortController;
  partPath: string;
  fileRecordId: string | null;
}

class DownloadQueueManager {
  private jobs = new Map<string, InternalJob>();

  listJobs(): DownloadJob[] {
    return Array.from(this.jobs.values())
      .map((j) => this.stripInternal(j))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getJob(id: string): DownloadJob | null {
    const j = this.jobs.get(id);
    return j ? this.stripInternal(j) : null;
  }

  async startDownload(params: {
    modelId: string;
    filename: string;
    expectedSizeBytes?: number;
  }): Promise<DownloadJob> {
    if (!isValidRepoId(params.modelId)) {
      throw new Error('Geçersiz Hugging Face model kimliği.');
    }
    const url = buildDownloadUrl(params.modelId, params.filename);
    const validated = validateHuggingFaceDownloadUrl(url);
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    const expected = Math.max(0, Number(params.expectedSizeBytes || 0));
    if (expected > 0 && !storageManager.hasCapacity(expected)) {
      throw new Error('Bu dosya için yeterli depolama kotası yok. Önce alan açın veya kotayı artırın.');
    }
    if (storageManager.getMode() === 'temp_cache' && expected > 512 * 1024 * 1024) {
      throw new Error(
        'Geçici oturum depolamasında tek seferde en fazla 512 MB dosya indirilebilir.',
      );
    }

    const id = crypto.randomUUID();
    const safeName = sanitizeFilename(params.filename);
    const partPath = resolveSafePath(storageManager.getPartialDir(), `${id}_${safeName}.part`);
    if (!partPath) {
      throw new Error('Geçersiz indirme hedef yolu.');
    }

    const now = new Date().toISOString();
    const job: InternalJob = {
      id,
      modelId: params.modelId,
      filename: safeName,
      url: validated.url.toString(),
      status: 'queued',
      downloadedBytes: 0,
      totalBytes: expected,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      supportsRange: true,
      storageMode: storageManager.getMode(),
      gcsUri: null,
      localPath: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      partPath,
      fileRecordId: null,
    };

    this.jobs.set(id, job);
    void this.runStream(job, false);
    return this.stripInternal(job);
  }

  pauseDownload(id: string): DownloadJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error('İndirme görevi bulunamadı.');
    if (job.status === 'downloading' || job.status === 'queued') {
      job.abortController?.abort();
      job.status = 'paused';
      job.speedBytesPerSec = 0;
      job.etaSeconds = null;
      job.updatedAt = new Date().toISOString();
    }
    return this.stripInternal(job);
  }

  resumeDownload(id: string): DownloadJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error('İndirme görevi bulunamadı.');
    if (job.status !== 'paused' && job.status !== 'error') {
      throw new Error('Yalnızca duraklatılmış veya hatalı indirmeler devam ettirilebilir.');
    }
    job.errorMessage = null;
    void this.runStream(job, true);
    return this.stripInternal(job);
  }

  cancelDownload(id: string): DownloadJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error('İndirme görevi bulunamadı.');
    job.abortController?.abort();
    job.status = 'cancelled';
    job.speedBytesPerSec = 0;
    job.etaSeconds = null;
    job.updatedAt = new Date().toISOString();
    try {
      if (fs.existsSync(job.partPath)) fs.unlinkSync(job.partPath);
    } catch {
      // ignore
    }
    return this.stripInternal(job);
  }

  async deleteDownload(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.abortController?.abort();
    if (job.fileRecordId) {
      await storageManager.deleteFile(job.fileRecordId);
    }
    try {
      if (fs.existsSync(job.partPath)) fs.unlinkSync(job.partPath);
    } catch {
      // ignore
    }
    this.jobs.delete(id);
    return true;
  }

  private async runStream(job: InternalJob, isResume: boolean): Promise<void> {
    const controller = new AbortController();
    job.abortController = controller;
    job.status = 'downloading';
    job.storageMode = storageManager.getMode();
    job.updatedAt = new Date().toISOString();

    let startByte = 0;
    if (isResume && fs.existsSync(job.partPath)) {
      startByte = fs.statSync(job.partPath).size;
      job.downloadedBytes = startByte;
    } else if (!isResume && fs.existsSync(job.partPath)) {
      try {
        fs.unlinkSync(job.partPath);
      } catch {
        // ignore
      }
      job.downloadedBytes = 0;
    }

    const headers: Record<string, string> = {
      'User-Agent': 'TG-AI-Studio/1.0',
    };
    const token = (process.env.HF_TOKEN || '').trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (startByte > 0) {
      headers.Range = `bytes=${startByte}-`;
    }

    try {
      const response = await fetch(job.url, {
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });

      if (!response.ok && response.status !== 206) {
        throw new Error(`İndirme başarısız (${response.status}): ${response.statusText}`);
      }

      const acceptRanges = response.headers.get('accept-ranges');
      const isPartial = response.status === 206;
      job.supportsRange = isPartial || acceptRanges === 'bytes';

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (isPartial) {
        const rangeHeader = response.headers.get('content-range') || '';
        const match = rangeHeader.match(/\/(\d+)$/);
        if (match) {
          job.totalBytes = Number(match[1]);
        } else if (contentLength > 0) {
          job.totalBytes = startByte + contentLength;
        }
      } else {
        startByte = 0;
        job.downloadedBytes = 0;
        if (contentLength > 0) job.totalBytes = contentLength;
      }

      if (storageManager.getMode() === 'temp_cache' && job.totalBytes > 512 * 1024 * 1024) {
        throw new Error('Geçici oturum depolama sınırı (512 MB) aşıldı.');
      }
      if (job.totalBytes > 0 && !storageManager.hasCapacity(job.totalBytes - startByte)) {
        throw new Error('Yetersiz depolama kotası.');
      }

      const writeStream = fs.createWriteStream(job.partPath, { flags: isPartial ? 'a' : 'w' });
      const reader = response.body?.getReader();
      if (!reader) {
        writeStream.close();
        throw new Error('Sunucu yanıt akışı açılamadı.');
      }

      let windowBytes = 0;
      let windowStart = Date.now();
      let downloaded = startByte;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const buf = Buffer.from(value);
          writeStream.write(buf);
          downloaded += buf.length;
          windowBytes += buf.length;

          const nowMs = Date.now();
          const elapsedSec = (nowMs - windowStart) / 1000;
          if (elapsedSec >= 0.4) {
            job.speedBytesPerSec = Math.round(windowBytes / elapsedSec);
            job.downloadedBytes = downloaded;
            job.percent = job.totalBytes > 0 ? Math.min(99, Math.round((downloaded / job.totalBytes) * 100)) : 0;
            const remaining = Math.max(0, job.totalBytes - downloaded);
            job.etaSeconds = job.speedBytesPerSec > 0 && job.totalBytes > 0 ? Math.ceil(remaining / job.speedBytesPerSec) : null;
            job.updatedAt = new Date().toISOString();
            windowBytes = 0;
            windowStart = nowMs;
          }
        }
      }

      await new Promise<void>((resolve, reject) => {
        writeStream.end(() => resolve());
        writeStream.on('error', reject);
      });

      const stored = await storageManager.commitLocalFile({
        name: `${job.modelId.replace('/', '__')}__${job.filename}`,
        category: 'model',
        mimeType: 'application/octet-stream',
        tempFilePath: job.partPath,
      });

      job.fileRecordId = stored.id;
      job.downloadedBytes = stored.sizeBytes;
      job.totalBytes = stored.sizeBytes;
      job.percent = 100;
      job.speedBytesPerSec = 0;
      job.etaSeconds = 0;
      job.storageMode = stored.storageMode;
      job.gcsUri = stored.gcsUri;
      job.localPath = stored.downloadUrl;
      job.status = 'completed';
      job.updatedAt = new Date().toISOString();
      logStructured('info', 'download_completed', { id: job.id, modelId: job.modelId, bytes: stored.sizeBytes });
    } catch (err) {
      const latest = this.jobs.get(job.id);
      if (!latest || (controller.signal.aborted && (latest.status === 'paused' || latest.status === 'cancelled'))) {
        return;
      }
      job.status = 'error';
      job.speedBytesPerSec = 0;
      job.etaSeconds = null;
      job.errorMessage = err instanceof Error ? err.message : String(err);
      job.updatedAt = new Date().toISOString();
      logStructured('warn', 'download_error', { id: job.id, error: job.errorMessage });
    }
  }

  private stripInternal(job: InternalJob): DownloadJob {
    return {
      id: job.id,
      modelId: job.modelId,
      filename: job.filename,
      url: job.url,
      status: job.status,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      percent: job.percent,
      speedBytesPerSec: job.speedBytesPerSec,
      etaSeconds: job.etaSeconds,
      supportsRange: job.supportsRange,
      storageMode: job.storageMode,
      gcsUri: job.gcsUri,
      localPath: job.localPath,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }
}

export const downloadManager = new DownloadQueueManager();
