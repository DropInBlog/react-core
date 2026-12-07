import { FetchPostOptions, RenderedResponse, ResolvedDropInBlogConfig } from './types';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

interface RequestOptions {
  searchParams?: Record<string, string | number | undefined>;
  fields?: string[];
  skipCache?: boolean;
}

const joinSearchParams = (
  init: Record<string, string | number | undefined> | undefined,
  url: URL
) => {
  if (!init) return;
  Object.entries(init).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    url.searchParams.set(key, String(value));
  });
};

export class DropInBlogClient {
  private cache = new Map<string, CacheEntry<RenderedResponse>>();
  private inflight = new Map<string, Promise<RenderedResponse>>();

  constructor(private readonly config: ResolvedDropInBlogConfig) {}

  private buildUrl(path: string, options: RequestOptions = {}) {
    const trimmedPath = path.replace(/^\/+/, '');
    const url = new URL(
      `${this.config.apiBaseUrl}/blog/${this.config.blogId}/rendered/${trimmedPath}`
    );

    const fieldsToUse = options.fields ?? this.config.defaultFields;
    if (fieldsToUse?.length) {
      url.searchParams.set('fields', fieldsToUse.join(','));
    }

    joinSearchParams(options.searchParams, url);

    if (typeof window !== 'undefined' && window.location?.origin) {
      url.searchParams.set(
        'blogurl',
        window.location.origin + this.config.basePath
      );
    }

    return url;
  }

  private buildCacheKey(url: URL) {
    return url.toString();
  }

  private async request<T extends RenderedResponse = RenderedResponse>(
    path: string,
    options: RequestOptions = {}
  ): Promise<T> {
    const url = this.buildUrl(path, options);
    const cacheKey = this.buildCacheKey(url);

    if (!options.skipCache) {
      const cached = this.cache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.data as T;
      }

      const existing = this.inflight.get(cacheKey);
      if (existing) {
        return existing as Promise<T>;
      }
    }

    const promise = this.performRequest<T>(url, cacheKey, options.skipCache ?? false);

    if (!options.skipCache) {
      this.inflight.set(cacheKey, promise as Promise<RenderedResponse>);
      // Track completion to clear the in-flight entry. The trailing `.catch`
      // swallows rejections on THIS chain only so a failed request (e.g. a 404)
      // doesn't surface as an unhandledRejection and crash the host process.
      // The original `promise` is still returned, so callers receive the error.
      promise
        .finally(() => {
          this.inflight.delete(cacheKey);
        })
        .catch(() => undefined);
    }

    return promise;
  }

  private async performRequest<T extends RenderedResponse = RenderedResponse>(
    url: URL,
    cacheKey: string,
    skipCache: boolean
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      // apiToken fallback keeps a resolved config from an older adapter
      // package (which still sets the legacy field) authenticating.
      Authorization: `Bearer ${this.config.apiKey || this.config.apiToken}`,
    };
    if (this.config.packageSource) {
      headers['X-Dib-Package'] = this.config.packageSource;
    }

    // Next.js caches a fetch without its own cache option in its Data Cache
    // until the next deploy when the route sets fetchCache = 'default-cache',
    // as Catalyst's [locale] layout does. Expire it with the client cache, and
    // never store a preview. Other fetch implementations ignore `next`.
    const cacheInit = skipCache
      ? { cache: 'no-store' as const }
      : { next: { revalidate: Math.ceil(this.config.cacheTtlMs / 1000) } };

    const response = await this.config.fetchImpl(url.toString(), {
      headers,
      ...cacheInit,
    } as RequestInit);

    if (!response.ok) {
      const errorPayload = await response.text();
      throw new Error(
        `DropInBlog request failed (${response.status}): ${errorPayload}`
      );
    }

    const json = (await response.json()) as { data: T } | T;
    const data = 'data' in json ? json.data : json;

    if (!skipCache) {
      this.cache.set(cacheKey, {
        data,
        expiresAt: Date.now() + this.config.cacheTtlMs,
      });
    }

    return data;
  }

  public clearCache() {
    this.cache.clear();
  }

  fetchMainList(page = 1) {
    return this.request('list', {
      searchParams: { page: page > 1 ? page : undefined },
    });
  }

  fetchCategory(slug: string, page = 1) {
    return this.request(`list/category/${encodeURIComponent(slug)}`, {
      searchParams: { page: page > 1 ? page : undefined },
    });
  }

  fetchAuthor(slug: string, page = 1) {
    return this.request(`list/author/${encodeURIComponent(slug)}`, {
      searchParams: { page: page > 1 ? page : undefined },
    });
  }

  fetchPost(slug: string, options: FetchPostOptions = {}) {
    // A preview is a draft or scheduled post that is still being edited, so it
    // skips the cache to always show the latest saved version.
    return this.request(`post/${encodeURIComponent(slug)}`, {
      searchParams: { preview: options.preview || undefined },
      skipCache: !!options.preview,
    });
  }

  fetchSitemap() {
    return this.request('sitemap', { fields: [] });
  }

  fetchFeed() {
    return this.request('feed', { fields: [] });
  }

  fetchCategoryFeed(slug: string) {
    return this.request(`feed/category/${encodeURIComponent(slug)}`, { fields: [] });
  }

  fetchAuthorFeed(slug: string) {
    return this.request(`feed/author/${encodeURIComponent(slug)}`, { fields: [] });
  }
}

export type { RenderedResponse } from './types';
