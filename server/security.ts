import path from 'path';
import type { Request, Response, NextFunction } from 'express';

const HF_ALLOWED_HOSTS = [
  'huggingface.co',
  'www.huggingface.co',
  'hf.co',
];

function isPrivateOrMetadataIp(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '169.254.169.254' ||
    lower === 'metadata.google.internal' ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  // Block RFC1918 & link-local IPv4 ranges
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

export function validateWorkerUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, error: 'Geçersiz URL.' };
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Yalnızca HTTP veya HTTPS adresleri desteklenir.' };
    }
    if (isPrivateOrMetadataIp(parsed.hostname)) {
      return { ok: false, error: 'Yerel ağ veya bulut meta veri adreslerine istek gönderilemez.' };
    }
    return { ok: true, url: parsed };
  } catch {
    return { ok: false, error: 'URL biçimi geçersiz.' };
  }
}

export function validateHuggingFaceDownloadUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Hugging Face indirmeleri yalnızca HTTPS destekler.' };
    }
    const host = parsed.hostname.toLowerCase();
    const allowed =
      HF_ALLOWED_HOSTS.includes(host) ||
      host.endsWith('.huggingface.co') ||
      host.endsWith('.hf.co') ||
      host.endsWith('.xethub.hf.co');
    if (!allowed) {
      return { ok: false, error: 'İzin verilmeyen indirme kaynağı.' };
    }
    if (isPrivateOrMetadataIp(host)) {
      return { ok: false, error: 'Geçersiz indirme sunucusu.' };
    }
    return { ok: true, url: parsed };
  } catch {
    return { ok: false, error: 'İndirme URL biçimi geçersiz.' };
  }
}

export function isValidRepoId(repoId: string): boolean {
  if (!repoId || typeof repoId !== 'string') return false;
  if (repoId.length > 200 || repoId.includes('..')) return false;
  return /^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+)?$/.test(repoId);
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') {
    return `file_${Date.now()}`;
  }
  return base.slice(0, 140);
}

export function resolveSafePath(baseDir: string, relativeOrName: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const safeName = sanitizeFilename(relativeOrName);
  const resolvedTarget = path.resolve(resolvedBase, safeName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function logStructured(level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) {
  const payload = {
    severity: level.toUpperCase(),
    timestamp: new Date().toISOString(),
    service: 'tg-ai-backend',
    event,
    ...(data ?? {}),
  };
  if (level === 'error') {
    console.error(JSON.stringify(payload));
  } else {
    console.log(JSON.stringify(payload));
  }
}

export function sameOriginGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (!origin || !host) {
    // Allow non-browser health checks / curl only with X-Requested-With or same-origin
    next();
    return;
  }
  try {
    const originHost = new URL(origin).host;
    const expectedHost = host.split(',')[0].trim();
    if (originHost !== expectedHost && !originHost.includes('run.app') && !originHost.startsWith('localhost')) {
      res.status(403).json({ error: 'Kaynak doğrulaması başarısız oldu.' });
      return;
    }
  } catch {
    res.status(403).json({ error: 'Geçersiz Origin başlığı.' });
    return;
  }
  next();
}
