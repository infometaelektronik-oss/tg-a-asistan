import type { HFModelSummary, TaskCategory } from '../types/tgai.ts';

const CATALOG_CACHE_PREFIX = 'tgai_catalog_cache_';

export async function fetchCatalogModels(params: {
  search?: string;
  category?: TaskCategory;
  format?: string;
  license?: string;
  browserOnly?: boolean;
  sort?: 'downloads' | 'likes' | 'lastModified' | 'trendingScore' | 'createdAt';
  limit?: number;
  offset?: number;
}): Promise<{ models: HFModelSummary[]; totalReturned: number; hasMore: boolean; offline?: boolean }> {
  const qs = new URLSearchParams({
    search: params.search || '',
    category: params.category || 'all',
    format: params.format || 'all',
    license: params.license || 'all',
    browserOnly: params.browserOnly ? 'true' : 'false',
    sort: params.sort || 'downloads',
    limit: String(params.limit ?? 18),
    offset: String(params.offset ?? 0),
  });
  const cacheKey = `${CATALOG_CACHE_PREFIX}${qs.toString()}`;

  try {
    const res = await fetch(`/api/hf/models?${qs.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    try {
      sessionStorage.setItem(cacheKey, JSON.stringify(data));
    } catch {
      // ignore
    }
    return data;
  } catch (err) {
    // Offline/cache fallback
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        return { ...(JSON.parse(cached) as { models: HFModelSummary[]; totalReturned: number; hasMore: boolean }), offline: true };
      }
    } catch {
      // ignore
    }
    throw err instanceof Error ? err : new Error('Hugging Face kataloğuna erişilemiyor.');
  }
}

export async function fetchBrowserRunnableModels(params: {
  task: string;
  limit?: number;
  search?: string;
}): Promise<HFModelSummary[]> {
  const qs = new URLSearchParams({
    task: params.task,
    limit: String(params.limit ?? 30),
    ...(params.search ? { search: params.search } : {}),
  });
  const cacheKey = `${CATALOG_CACHE_PREFIX}browser_${qs.toString()}`;

  try {
    const res = await fetch(`/api/hf/browser-models?${qs.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data.models) ? (data.models as HFModelSummary[]) : [];
    try {
      localStorage.setItem(cacheKey, JSON.stringify(list));
    } catch {
      // ignore
    }
    return list;
  } catch {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) return JSON.parse(cached) as HFModelSummary[];
    } catch {
      // ignore
    }
    return [];
  }
}
