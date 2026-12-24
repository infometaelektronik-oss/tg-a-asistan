import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response } from 'express';
import { z } from 'zod';

/**
 * Validates that a user-supplied Google Colab tunnel URL is strictly HTTPS
 * and does NOT point to loopback, private, or cloud metadata networks.
 */
export function validateColabBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Geçersiz Colab URL formatı. Örnek: https://ornek-adres.trycloudflare.com');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Güvenlik için yalnızca https:// ile başlayan Colab tünel adresleri kabul edilir.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL içerisinde kullanıcı adı veya parola bulunamaz.');
  }

  const host = parsed.hostname.toLowerCase();
  const isBlockedLiteral =
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '169.254.169.254' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^127\./.test(host);

  if (isBlockedLiteral) {
    throw new Error('Yerel veya özel ağ adreslerine bağlantı güvenlik nedeniyle engellendi.');
  }

  const allowedSuffixes = [
    '.trycloudflare.com',
    '.ngrok-free.app',
    '.ngrok-free.dev',
    '.ngrok.io',
    '.loca.lt',
    '.gradio.live',
    '.run.app',
  ];
  const isAllowedHost = allowedSuffixes.some((suffix) => host.endsWith(suffix));
  if (!isAllowedHost) {
    throw new Error(
      'Güvenlik için yalnızca bilinen genel tünel adresleri kabul edilir (ör. *.trycloudflare.com).',
    );
  }

  return `${parsed.protocol}//${parsed.host}`;
}

export const ColabConnectionSchema = z.object({
  baseUrl: z.string().min(8).max(300).optional(),
  apiKey: z.string().min(8).max(300).optional(),
});

export function buildColabHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey.trim()}`,
    'Content-Type': 'application/json',
  };
}

// --- Server-side HttpOnly Cookie Colab Session Vault ---
const COLAB_COOKIE_NAME = 'tgai_colab_sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const SESSION_STORE_DIR = path.join(process.cwd(), '.runtime');
const SESSION_STORE_FILE = path.join(SESSION_STORE_DIR, 'colab-sessions.json');

interface SavedColabSession {
  baseUrl: string;
  apiKey: string;
  updatedAt: number;
}

const COLAB_SESSIONS = new Map<string, SavedColabSession>();

function loadSessionsFromDisk(): void {
  try {
    if (!fs.existsSync(SESSION_STORE_FILE)) return;
    const raw = fs.readFileSync(SESSION_STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, SavedColabSession>;
    const now = Date.now();
    for (const [sid, entry] of Object.entries(parsed)) {
      if (
        /^[a-f0-9]{64}$/.test(sid) &&
        entry &&
        typeof entry.baseUrl === 'string' &&
        typeof entry.updatedAt === 'number' &&
        now - entry.updatedAt <= SESSION_TTL_MS
      ) {
        COLAB_SESSIONS.set(sid, {
          baseUrl: entry.baseUrl,
          apiKey: typeof entry.apiKey === 'string' ? entry.apiKey : '',
          updatedAt: entry.updatedAt,
        });
      }
    }
  } catch {
    // ignore corrupt/unreadable session file
  }
}

function flushSessionsToDisk(): void {
  try {
    fs.mkdirSync(SESSION_STORE_DIR, { recursive: true, mode: 0o700 });
    const obj: Record<string, SavedColabSession> = {};
    for (const [sid, entry] of COLAB_SESSIONS.entries()) {
      obj[sid] = entry;
    }
    const tmpFile = `${SESSION_STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(obj), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpFile, SESSION_STORE_FILE);
  } catch {
    // ignore disk write errors gracefully
  }
}

loadSessionsFromDisk();

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function getSessionIdFromReq(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const sid = cookies[COLAB_COOKIE_NAME];
  return sid && /^[a-f0-9]{64}$/.test(sid) ? sid : null;
}

function buildCookieHeader(req: Request, value: string, maxAgeSec: number): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = req.secure || forwardedProto.includes('https') || process.env.NODE_ENV === 'production';
  const attrs = [
    `${COLAB_COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

function pruneExpiredSessions(): boolean {
  const now = Date.now();
  let removed = false;
  for (const [k, v] of COLAB_SESSIONS.entries()) {
    if (now - v.updatedAt > SESSION_TTL_MS) {
      COLAB_SESSIONS.delete(k);
      removed = true;
    }
  }
  return removed;
}

export function getSavedColabSession(req: Request): SavedColabSession | null {
  if (pruneExpiredSessions()) flushSessionsToDisk();
  const sid = getSessionIdFromReq(req);
  if (!sid) return null;
  const entry = COLAB_SESSIONS.get(sid);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > SESSION_TTL_MS) {
    COLAB_SESSIONS.delete(sid);
    flushSessionsToDisk();
    return null;
  }
  return entry;
}

export function saveColabSession(req: Request, res: Response, baseUrl: string, apiKey: string): void {
  pruneExpiredSessions();
  const existingSid = getSessionIdFromReq(req);
  const sid = existingSid || crypto.randomBytes(32).toString('hex');
  const trimmedKey = apiKey.trim();
  const envKey = getEnvColabApiKey();
  // Never duplicate the env secret onto disk; read it dynamically from process.env instead.
  COLAB_SESSIONS.set(sid, {
    baseUrl,
    apiKey: envKey && trimmedKey === envKey ? '' : trimmedKey,
    updatedAt: Date.now(),
  });
  flushSessionsToDisk();
  res.setHeader('Set-Cookie', buildCookieHeader(req, sid, Math.floor(SESSION_TTL_MS / 1000)));
}

export function clearColabSession(req: Request, res: Response): void {
  const sid = getSessionIdFromReq(req);
  if (sid) {
    COLAB_SESSIONS.delete(sid);
    flushSessionsToDisk();
  }
  res.setHeader('Set-Cookie', buildCookieHeader(req, '', 0));
}

export function getEnvColabApiKey(): string {
  return (process.env.Colab_API_Key || process.env.COLAB_API_KEY || '').trim();
}

export function isEnvColabKeyConfigured(): boolean {
  return Boolean(getEnvColabApiKey());
}

export function resolveColabCredentials(
  req: Request,
  raw: { baseUrl?: string; apiKey?: string },
): { baseUrl: string; apiKey: string; keySource: 'request' | 'session' | 'env' } {
  const saved = getSavedColabSession(req);
  const envKey = getEnvColabApiKey();
  const rawUrl = (raw.baseUrl || '').trim() || saved?.baseUrl || '';
  const reqKey = (raw.apiKey || '').trim();
  const sessKey = (saved?.apiKey || '').trim();

  let rawKey = '';
  let keySource: 'request' | 'session' | 'env' = 'request';
  if (reqKey) {
    rawKey = reqKey;
    keySource = 'request';
  } else if (sessKey) {
    rawKey = sessKey;
    keySource = 'session';
  } else if (envKey) {
    rawKey = envKey;
    keySource = 'env';
  }

  if (!rawUrl) {
    throw new Error('Colab tünel URL adresi bulunamadı. Lütfen Colab URL adresini girin.');
  }
  if (!rawKey) {
    throw new Error('Colab API anahtarı bulunamadı. Lütfen API Key girin veya Colab_API_Key gizli ayarını tanımlayın.');
  }
  return {
    baseUrl: validateColabBaseUrl(rawUrl),
    apiKey: rawKey,
    keySource,
  };
}

export type ColabModelCategory = 'all' | 'recommended' | 'chat' | 'coding' | 'uncensored' | 'small' | 'medium';

export interface ColabModelCandidate {
  id: string;
  author: string;
  name: string;
  pipelineTag: string;
  downloads: number;
  likes: number;
  license: string;
  paramsBillions: number | null;
  paramsLabel: string;
  estimatedVram4bitMb: number | null;
  estimatedVramFp16Mb: number | null;
  recommendedQuant: '4bit' | 'fp16' | 'fp32';
  fitStatus: 'fits' | 'tight' | 'too_large' | 'unknown';
  fitLabelTr: string;
  isReasoningModel?: boolean;
  categoryTags: string[];
  repoUrl: string;
}

function estimateParamsBillions(id: string, safetensorsTotal?: number): number | null {
  if (typeof safetensorsTotal === 'number' && safetensorsTotal > 10_000_000) {
    return +(safetensorsTotal / 1e9).toFixed(2);
  }
  const match = id.match(/(\d+(?:\.\d+)?)\s*[bB](?![a-zA-Z0-9])/);
  if (match) {
    const val = Number(match[1]);
    if (val > 0 && val <= 1000) return val;
  }
  const mMatch = id.match(/(\d+(?:\.\d+)?)\s*[mM](?![a-zA-Z0-9])/);
  if (mMatch) {
    const val = Number(mMatch[1]);
    if (val > 50 && val <= 999) return +(val / 1000).toFixed(2);
  }
  return null;
}

function extractLicenseTag(tags: string[]): string {
  const lic = tags.find((t) => t.startsWith('license:'));
  return lic ? lic.replace('license:', '') : 'belirtilmemiş';
}

function classifyColabTags(id: string, tags: string[]): string[] {
  const text = `${id} ${tags.join(' ')}`.toLowerCase();
  const out: string[] = [];
  if (/coder|code|starcoder|codellama|deepseek-coder|devstral/.test(text)) out.push('coding');
  if (/uncensored|abliterated|heretic|dolphin|unfiltered|no-refusal|obliterated/.test(text)) out.push('uncensored');
  if (/instruct|chat|it\b|assistant|r1|qwen|llama|mistral|gemma|phi|smollm/.test(text)) out.push('chat');
  return out;
}

const HF_COLAB_CACHE = new Map<string, { expiresAt: number; data: ColabModelCandidate[] }>();

/**
 * Discovers live, open (non-gated) text-generation Hugging Face models suitable
 * for running via Transformers on a Google Colab GPU (e.g., Tesla T4 15 GB VRAM).
 */
export async function discoverColabModels(params: {
  search?: string;
  category?: ColabModelCategory;
  vramTotalMb?: number;
  hasBnb?: boolean;
  limit?: number;
}): Promise<ColabModelCandidate[]> {
  const search = (params.search || '').trim();
  const category = params.category || 'recommended';
  const vramTotalMb = params.vramTotalMb && params.vramTotalMb > 0 ? params.vramTotalMb : 14913;
  const hasBnb = params.hasBnb !== false;
  const limit = Math.min(Math.max(params.limit || 40, 10), 80);

  // Use ~88% of VRAM as usable budget (CUDA context + KV cache headroom)
  const usableVramMb = Math.round(vramTotalMb * 0.88);
  const cacheKey = `colab:${category}:${search.toLowerCase()}:${usableVramMb}:${hasBnb}:${limit}`;
  const hit = HF_COLAB_CACHE.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data;
  }

  // Construct targeted live Hugging Face query
  let queryTerm = search;
  if (!queryTerm) {
    if (category === 'coding') queryTerm = 'coder instruct';
    else if (category === 'uncensored') queryTerm = 'uncensored abliterated';
    else if (category === 'small') queryTerm = 'Instruct 1.5B OR 3B';
    else if (category === 'medium') queryTerm = 'Instruct 7B';
    else if (category === 'chat' || category === 'recommended') queryTerm = 'Instruct';
  }

  const fetchList = async (q: string, lim: number, sort = 'downloads') => {
    const qs = new URLSearchParams({
      pipeline_tag: 'text-generation',
      sort,
      direction: '-1',
      limit: String(lim),
      library: 'transformers',
    });
    if (q) qs.set('search', q);
    qs.append('expand[]', 'pipeline_tag');
    qs.append('expand[]', 'tags');
    qs.append('expand[]', 'downloads');
    qs.append('expand[]', 'likes');
    qs.append('expand[]', 'gated');
    qs.append('expand[]', 'private');
    qs.append('expand[]', 'safetensors');

    const url = `https://huggingface.co/api/models?${qs.toString()}`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'TG-AI/2.0' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      throw new Error(`Hugging Face katalog yanıtı alınamadı (HTTP ${res.status}).`);
    }
    return (await res.json()) as Array<Record<string, unknown>>;
  };

  let rawItems: Array<Record<string, unknown>> = [];
  if (category === 'small' && !search) {
    rawItems = await fetchList('Instruct', 80, 'downloads');
  } else if (category === 'medium' && !search) {
    rawItems = await fetchList('Instruct', 100, 'downloads');
  } else if (category === 'uncensored' && !search) {
    const [a, b] = await Promise.all([
      fetchList('abliterated', 40, 'downloads'),
      fetchList('uncensored', 40, 'likes'),
    ]);
    const seen = new Set<string>();
    for (const item of [...a, ...b]) {
      const id = String(item.id || '');
      if (id && !seen.has(id)) {
        seen.add(id);
        rawItems.push(item);
      }
    }
  } else if (category === 'coding' && !search) {
    const [a, b] = await Promise.all([
      fetchList('Coder-Instruct', 40, 'downloads'),
      fetchList('coder', 40, 'likes'),
    ]);
    const seen = new Set<string>();
    for (const item of [...a, ...b]) {
      const id = String(item.id || '');
      if (id && !seen.has(id)) {
        seen.add(id);
        rawItems.push(item);
      }
    }
  } else if (category === 'recommended' && !search) {
    const [qwen, general] = await Promise.all([
      fetchList('Qwen2.5', 40, 'downloads'),
      fetchList('Instruct', 60, 'downloads'),
    ]);
    const seen = new Set<string>();
    for (const item of [...qwen, ...general]) {
      const id = String(item.id || '');
      if (id && !seen.has(id)) {
        seen.add(id);
        rawItems.push(item);
      }
    }
  } else {
    rawItems = await fetchList(queryTerm, Math.max(limit * 2, 60), search ? 'downloads' : 'downloads');
  }

  const results: ColabModelCandidate[] = [];
  for (const item of rawItems) {
    const id = typeof item.id === 'string' ? item.id : '';
    if (!id || !id.includes('/')) continue;
    // Skip gated/private repos and GGUF/ONNX-only repos (Colab server uses Transformers safetensors/torch!)
    if (item.gated || item.private) continue;
    const lowerId = id.toLowerCase();
    if (/(?:^|[-_./\s])(gguf|onnx|gptq|awq|exl2|mlx|fp8|nvfp4|stq|vl)(?:$|[-_./\s])/.test(lowerId) || /iq\d_/.test(lowerId)) {
      continue;
    }

    const tags = Array.isArray(item.tags) ? (item.tags as string[]) : [];
    const safetensors = item.safetensors as { total?: number } | undefined;
    const paramsBillions = estimateParamsBillions(id, safetensors?.total);
    const categoryTags = classifyColabTags(id, tags);

    // Rough real VRAM formulas (weights + ~1.1 GB runtime/KV cache headroom)
    const estimatedVram4bitMb = paramsBillions ? Math.round(paramsBillions * 640 + 1100) : null;
    const estimatedVramFp16Mb = paramsBillions ? Math.round(paramsBillions * 2150 + 1200) : null;

    let recommendedQuant: '4bit' | 'fp16' | 'fp32' = hasBnb ? '4bit' : 'fp16';
    if (!vramTotalMb || vramTotalMb < 1024) {
      recommendedQuant = 'fp32';
    } else if (estimatedVramFp16Mb && estimatedVramFp16Mb <= usableVramMb * 0.72) {
      recommendedQuant = 'fp16';
    } else if (hasBnb && estimatedVram4bitMb && estimatedVram4bitMb <= usableVramMb) {
      recommendedQuant = '4bit';
    }

    const isReasoningModel = /(?:^|[-_./\s])(?:r1|qwq|thinking|reasoning|think|qwen3|gemma-4|deepseek-r1)(?:$|[-_./\s])/i.test(id);
    const activeVram = recommendedQuant === '4bit' ? estimatedVram4bitMb : estimatedVramFp16Mb;
    let fitStatus: ColabModelCandidate['fitStatus'] = 'unknown';
    let fitLabelTr = 'Boyut belirsiz';
    if (activeVram !== null) {
      if (activeVram <= usableVramMb * 0.85) {
        fitStatus = 'fits';
        fitLabelTr = isReasoningModel
          ? `Uyumlu (${recommendedQuant.toUpperCase()}) · Düşünen (Yavaş)`
          : `Hızlı & Uyumlu (${recommendedQuant.toUpperCase()})`;
      } else if (activeVram <= usableVramMb) {
        fitStatus = 'tight';
        fitLabelTr = `Sınırda (${recommendedQuant.toUpperCase()})`;
      } else {
        fitStatus = 'too_large';
        fitLabelTr = 'VRAM yetersiz';
      }
    }

    // Category filters
    if (category === 'small' && !(paramsBillions !== null && paramsBillions <= 3.5)) continue;
    if (category === 'medium' && !(paramsBillions !== null && paramsBillions > 3.5 && paramsBillions <= 9.5)) continue;
    if (category === 'coding' && !search && !categoryTags.includes('coding')) continue;
    if (category === 'uncensored' && !search && !categoryTags.includes('uncensored')) continue;
    if (category === 'recommended' && !search) {
      if (fitStatus === 'too_large' || fitStatus === 'unknown') continue;
      if (paramsBillions !== null && paramsBillions < 0.4) continue;
    }

    const [author, ...rest] = id.split('/');
    results.push({
      id,
      author,
      name: rest.join('/'),
      pipelineTag: typeof item.pipeline_tag === 'string' ? item.pipeline_tag : 'text-generation',
      downloads: typeof item.downloads === 'number' ? item.downloads : 0,
      likes: typeof item.likes === 'number' ? item.likes : 0,
      license: extractLicenseTag(tags),
      paramsBillions,
      paramsLabel: paramsBillions ? (paramsBillions < 1 ? `${Math.round(paramsBillions * 1000)}M` : `${paramsBillions}B`) : '—',
      estimatedVram4bitMb,
      estimatedVramFp16Mb,
      recommendedQuant,
      fitStatus,
      fitLabelTr,
      isReasoningModel,
      categoryTags,
      repoUrl: `https://huggingface.co/${id}`,
    });
  }

  // Always prioritize fast non-reasoning fitting models ahead of slow thinking/too-large entries
  results.sort((a, b) => {
    const score = (x: ColabModelCandidate) => {
      const fitScore = x.fitStatus === 'fits' ? 30 : x.fitStatus === 'tight' ? 20 : x.fitStatus === 'unknown' ? 10 : 0;
      const speedBonus = x.isReasoningModel ? 0 : 8;
      const fp16Bonus = x.recommendedQuant === 'fp16' ? 2 : 0;
      return fitScore + speedBonus + fp16Bonus;
    };
    if (score(b) !== score(a)) return score(b) - score(a);
    return b.downloads - a.downloads;
  });

  const finalList = results.slice(0, limit);
  HF_COLAB_CACHE.set(cacheKey, { expiresAt: Date.now() + 3 * 60_000, data: finalList });
  return finalList;
}
