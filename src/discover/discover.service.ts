
import {
  BadGatewayException,
  GatewayTimeoutException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type DiscoverCategory =
  | 'all'
  | 'jobs'
  | 'scholarships'
  | 'funding'
  | 'business'
  | 'stores'
  | 'restaurants'
  | 'services';

export interface DiscoverSearchInput {
  query: string;
  category?: string;
  location?: string;
  page?: number;
  limit?: number;
}

export interface DiscoverResult {
  id: string;
  title: string;
  description: string;
  category: string;
  url: string;
  source: string;
  location: string;
  official: boolean;
  tags: string[];
  updatedAt: string | null;
}

export interface DiscoverSearchResponse {
  results: DiscoverResult[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  query: string;
  category: string;
  location: string;
  source: string;
  live: boolean;
  searchedAt: string;
}

interface CachedSearch {
  results: DiscoverResult[];
  searchedAt: string;
  expiresAt: number;
}

@Injectable()
export class DiscoverService {
  private readonly allowedCategories: DiscoverCategory[] = [
    'all',
    'jobs',
    'scholarships',
    'funding',
    'business',
    'stores',
    'restaurants',
    'services',
  ];

  private readonly categoryKeywords: Record<string, string[]> = {
    jobs: ['jobs', 'careers', 'vacancies', 'employment', 'internships'],
    scholarships: [
      'scholarships',
      'fellowships',
      'study opportunities',
      'education',
    ],
    funding: ['grants', 'funding', 'business finance', 'loans'],
    business: [
      'business services',
      'company registration',
      'business support',
      'consulting',
    ],
    stores: ['online stores', 'shopping', 'marketplaces', 'retail'],
    restaurants: ['restaurants', 'food', 'dining', 'cafes'],
    services: [
      'professional services',
      'local services',
      'service providers',
    ],
  };

  private readonly categoryMatchers: Record<string, string[]> = {
    jobs: [
      'job',
      'career',
      'vacancy',
      'employment',
      'recruit',
      'internship',
    ],
    scholarships: [
      'scholarship',
      'fellowship',
      'university',
      'admission',
      'study',
      'education',
    ],
    funding: ['grant', 'funding', 'finance', 'loan', 'investment'],
    business: [
      'business',
      'company',
      'enterprise',
      'registration',
      'consulting',
    ],
    stores: ['store', 'shop', 'shopping', 'marketplace', 'retail'],
    restaurants: ['restaurant', 'food', 'dining', 'cafe', 'eatery'],
    services: ['service', 'agency', 'professional', 'support'],
  };

  private readonly cache = new Map<string, CachedSearch>();

  private readonly rateLimits = new Map<
    string,
    { count: number; resetAt: number }
  >();

  private readonly cacheTtlMs = 2 * 60 * 1000;
  private readonly rateLimitWindowMs = 60 * 1000;
  private readonly rateLimitMax = 30;
  private readonly providerResultLimit = 20;
  private readonly defaultPageSize = 10;
  private readonly maxPageSize = 10;

  constructor(private readonly configService: ConfigService) {}

  checkRateLimit(ip: string): void {
    const now = Date.now();

    // Periodically remove expired rate-limit records.
    if (this.rateLimits.size > 5000) {
      for (const [key, value] of this.rateLimits.entries()) {
        if (value.resetAt <= now) {
          this.rateLimits.delete(key);
        }
      }
    }

    const current = this.rateLimits.get(ip);

    if (!current || current.resetAt <= now) {
      this.rateLimits.set(ip, {
        count: 1,
        resetAt: now + this.rateLimitWindowMs,
      });
      return;
    }

    if (current.count >= this.rateLimitMax) {
      throw new ServiceUnavailableException(
        'Discover search limit reached. Please try again shortly.',
      );
    }

    current.count += 1;
    this.rateLimits.set(ip, current);
  }

  async search(
    input: DiscoverSearchInput,
  ): Promise<DiscoverSearchResponse> {
    const query = String(input.query || '').trim();
    const category = this.normalizeCategory(input.category);
    const location = String(input.location || '').trim();

    const page = Math.max(1, Number(input.page) || 1);

    const limit = Math.min(
      this.maxPageSize,
      Math.max(1, Number(input.limit) || this.defaultPageSize),
    );

    if (query.length < 2) {
      return this.createEmptyResponse(
        query,
        category,
        location,
        page,
        limit,
      );
    }

    if (query.length > 150) {
      throw new BadGatewayException('Search query is too long.');
    }

    const cacheKey = this.createCacheKey(query, category, location);

    let cached = this.cache.get(cacheKey);

    if (cached && cached.expiresAt <= Date.now()) {
      this.cache.delete(cacheKey);
      cached = undefined;
    }

    if (!cached) {
      const results = await this.fetchProviderResults(
        query,
        category,
        location,
      );

      cached = {
        results,
        searchedAt: new Date().toISOString(),
        expiresAt: Date.now() + this.cacheTtlMs,
      };

      this.cache.set(cacheKey, cached);

      // Keep the in-memory cache bounded.
      if (this.cache.size > 500) {
        const oldestKey = this.cache.keys().next().value;

        if (oldestKey) {
          this.cache.delete(oldestKey);
        }
      }
    }

    const start = (page - 1) * limit;

    const paginatedResults = cached.results.slice(
      start,
      start + limit,
    );

    return {
      results: paginatedResults,
      total: cached.results.length,
      page,
      limit,
      hasMore: start + limit < cached.results.length,
      query,
      category,
      location,
      source: 'tavily',
      live: true,
      searchedAt: cached.searchedAt,
    };
  }

  private async fetchProviderResults(
    query: string,
    category: DiscoverCategory,
    location: string,
  ): Promise<DiscoverResult[]> {
    const apiKey = this.configService.get<string>('TAVILY_API_KEY');

    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Discover search is not configured yet.',
      );
    }

    const searchParts = [query];

    if (category !== 'all') {
      searchParts.push(...(this.categoryKeywords[category] || []));
    }

    if (location) {
      searchParts.push(`in ${location}`);
    }

    const searchQuery = [...new Set(searchParts)].join(' ');

    const controller = new AbortController();

    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      const response = await fetch(
        'https://api.tavily.com/search',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            api_key: apiKey,
            query: searchQuery,
            search_depth: 'advanced',
            topic: 'general',
            max_results: this.providerResultLimit,
            include_answer: false,
            include_raw_content: false,
          }),
          signal: controller.signal,
        },
      );

      if (response.status === 401 || response.status === 403) {
        throw new ServiceUnavailableException(
          'Discover search provider authentication failed.',
        );
      }

      if (response.status === 429 || response.status === 432) {
        throw new ServiceUnavailableException(
          'Discover search is temporarily rate limited. Please try again.',
        );
      }

      if (!response.ok) {
        throw new BadGatewayException(
          `Discover provider returned status ${response.status}.`,
        );
      }

      const data = await response.json();

      const providerResults = Array.isArray(data?.results)
        ? data.results
        : [];

      const normalized = providerResults
        .map((item: any) =>
          this.normalizeProviderResult(item, category),
        )
        .filter(
          (item: DiscoverResult | null): item is DiscoverResult =>
            Boolean(item),
        );

      return this.removeDuplicates(
        this.rankResults(
          normalized,
          query,
          category,
          location,
        ),
      );
    } catch (error: any) {
      if (
        error instanceof ServiceUnavailableException ||
        error instanceof BadGatewayException
      ) {
        throw error;
      }

      if (error?.name === 'AbortError') {
        throw new GatewayTimeoutException(
          'Discover search took too long. Please try again.',
        );
      }

      throw new BadGatewayException(
        'Unable to retrieve Discover results at this time.',
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private normalizeProviderResult(
    item: any,
    selectedCategory: DiscoverCategory,
  ): DiscoverResult | null {
    if (!item || typeof item.url !== 'string') {
      return null;
    }

    let parsedUrl: URL;

    try {
      parsedUrl = new URL(item.url);
    } catch {
      return null;
    }

    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return null;
    }

    const hostname = parsedUrl.hostname.replace(/^www\./, '');

    const title = this.cleanText(
      item.title || hostname,
      180,
    );

    const description = this.cleanText(
      item.content || item.description || '',
      600,
    );

    if (!title) {
      return null;
    }

    const category =
      selectedCategory === 'all'
        ? this.detectCategory(`${title} ${description}`)
        : selectedCategory;

    return {
      id: this.createResultId(parsedUrl.toString()),
      title,
      description:
        description ||
        'Visit the original website for more information.',
      category,
      url: parsedUrl.toString(),
      source: hostname,
      location: 'Online',
      // Search-engine results are not independently verified.
      official: false,
      tags: this.createTags(title, description, category),
      updatedAt: item.published_date || null,
    };
  }

  private rankResults(
    results: DiscoverResult[],
    query: string,
    category: DiscoverCategory,
    location: string,
  ): DiscoverResult[] {
    const queryTerms = this.tokenize(query);
    const locationTerms = this.tokenize(location);

    return results
      .map((item) => {
        const title = this.tokenize(item.title);
        const description = this.tokenize(item.description);
        const source = this.tokenize(item.source);

        let score = 0;

        for (const term of queryTerms) {
          if (title.includes(term)) score += 5;
          if (description.includes(term)) score += 2;
          if (source.includes(term)) score += 1;
        }

        if (category !== 'all' && item.category === category) {
          score += 3;
        }

        for (const term of locationTerms) {
          if (
            title.includes(term) ||
            description.includes(term)
          ) {
            score += 1;
          }
        }

        return { item, score };
      })
      .sort((a, b) => b.score - a.score)
      .map(({ item }) => item);
  }

  private removeDuplicates(
    results: DiscoverResult[],
  ): DiscoverResult[] {
    const seen = new Set<string>();
    const unique: DiscoverResult[] = [];

    for (const item of results) {
      try {
        const url = new URL(item.url);

        url.hash = '';
        url.search = '';

        const key = url
          .toString()
          .replace(/\/$/, '')
          .toLowerCase();

        if (seen.has(key)) continue;

        seen.add(key);
        unique.push(item);
      } catch {
        // Ignore malformed URLs.
      }
    }

    return unique;
  }

  private detectCategory(text: string): string {
    const normalized = text.toLowerCase();

    for (const [category, terms] of Object.entries(
      this.categoryMatchers,
    )) {
      if (
        terms.some((term) => normalized.includes(term))
      ) {
        return category;
      }
    }

    return 'services';
  }

  private createTags(
    title: string,
    description: string,
    category: string,
  ): string[] {
    const words = this.tokenize(`${title} ${description}`)
      .filter((word) => word.length > 3)
      .slice(0, 2);

    return [...new Set([category, ...words])].slice(0, 3);
  }

  private tokenize(value: string): string[] {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 1);
  }

  private cleanText(
    value: unknown,
    maxLength: number,
  ): string {
    return String(value || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLength);
  }

  private normalizeCategory(
    value?: string,
  ): DiscoverCategory {
    const category = String(value || 'all')
      .toLowerCase()
      .trim();

    return this.allowedCategories.includes(
      category as DiscoverCategory,
    )
      ? (category as DiscoverCategory)
      : 'all';
  }

  private createCacheKey(
    query: string,
    category: string,
    location: string,
  ): string {
    return [query, category, location]
      .map((value) => value.toLowerCase().trim())
      .join('|');
  }

  private createResultId(url: string): string {
    let hash = 0;

    for (let i = 0; i < url.length; i++) {
      hash = (hash * 31 + url.charCodeAt(i)) | 0;
    }

    return `web-${Math.abs(hash)}`;
  }

  private createEmptyResponse(
    query: string,
    category: string,
    location: string,
    page: number,
    limit: number,
  ): DiscoverSearchResponse {
    return {
      results: [],
      total: 0,
      page,
      limit,
      hasMore: false,
      query,
      category,
      location,
      source: 'tavily',
      live: true,
      searchedAt: new Date().toISOString(),
    };
  }
}
