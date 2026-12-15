
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import { Repository, ILike, In } from 'typeorm';

import { Job, JobPostType } from './job.entity';
import { CreateJobDto } from './dto/create-job.dto';
import { User } from '../users/user.entity';

interface JobsSessionCache {
  ids: number[];
  expiresAt: number;
}

@Injectable()
export class JobsService {
  private readonly SESSION_TTL = 15 * 60 * 1000;
  private readonly MAX_SESSIONS = 500;
  private readonly RECENT_DAYS = 3;

  private readonly sessionCache = new Map<string, JobsSessionCache>();

  constructor(
    @InjectRepository(Job)
    private readonly jobRepository: Repository<Job>,

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  // =====================================================
  // GENERAL HELPERS
  // =====================================================

  private cleanSessionCache() {
    const now = Date.now();

    for (const [key, value] of this.sessionCache.entries()) {
      if (value.expiresAt <= now) {
        this.sessionCache.delete(key);
      }
    }

    while (this.sessionCache.size > this.MAX_SESSIONS) {
      const oldestKey = this.sessionCache.keys().next().value;

      if (!oldestKey) break;

      this.sessionCache.delete(oldestKey);
    }
  }

  private validateSessionId(sessionId: string): string {
    const clean = String(sessionId || '').trim();

    if (!clean || clean.length < 8 || clean.length > 128) {
      throw new BadRequestException('A valid discovery session is required.');
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(clean)) {
      throw new BadRequestException('Invalid discovery session.');
    }

    return clean;
  }

  /**
   * Deterministic pseudo-random generator.
   * The same session and post group produce the same order.
   */
  private createSeededRandom(seedText: string): () => number {
    let seed = 2166136261;

    for (let i = 0; i < seedText.length; i++) {
      seed ^= seedText.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }

    return () => {
      seed += 0x6D2B79F5;

      let value = seed;

      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  private seededShuffle<T>(items: T[], seed: string): T[] {
    const result = [...items];
    const random = this.createSeededRandom(seed);

    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));

      [result[i], result[j]] = [result[j], result[i]];
    }

    return result;
  }

  /**
   * Interleaves recent and older posts using a weighted schedule.
   * The target distribution is approximately 30% recent and 70% older.
   * If one group runs out, the remaining group fills the feed.
   */
  private buildDiscoveryOrder(
    posts: Job[],
    sessionId: string,
    postType: string,
  ): number[] {
    const cutoff = new Date(
      Date.now() - this.RECENT_DAYS * 24 * 60 * 60 * 1000,
    );

    const recent: Job[] = [];
    const older: Job[] = [];

    for (const post of posts) {
      const createdAt = post.createdAt
        ? new Date(post.createdAt)
        : new Date(0);

      if (createdAt >= cutoff) {
        recent.push(post);
      } else {
        older.push(post);
      }
    }

    const shuffledRecent = this.seededShuffle(
      recent,
      `${sessionId}:${postType}:recent`,
    );

    const shuffledOlder = this.seededShuffle(
      older,
      `${sessionId}:${postType}:older`,
    );

    const ordered: Job[] = [];

    let recentIndex = 0;
    let olderIndex = 0;

    while (
      recentIndex < shuffledRecent.length ||
      olderIndex < shuffledOlder.length
    ) {
      const recentRemaining = recentIndex < shuffledRecent.length;
      const olderRemaining = olderIndex < shuffledOlder.length;

      if (!recentRemaining) {
        ordered.push(shuffledOlder[olderIndex++]);
        continue;
      }

      if (!olderRemaining) {
        ordered.push(shuffledRecent[recentIndex++]);
        continue;
      }

      const totalSelected = recentIndex + olderIndex;

      const nextRecentRatio =
        (recentIndex + 1) / 0.3;

      const nextOlderRatio =
        (olderIndex + 1) / 0.7;

      if (
        totalSelected === 0 ||
        nextRecentRatio < nextOlderRatio
      ) {
        ordered.push(shuffledRecent[recentIndex++]);
      } else {
        ordered.push(shuffledOlder[olderIndex++]);
      }
    }

    return ordered.map(post => Number(post.id));
  }

  private async getSessionPostIds(
    sessionId: string,
    postType: string,
  ): Promise<number[]> {
    this.cleanSessionCache();

    const cleanSession = this.validateSessionId(sessionId);

    const cacheKey = `${cleanSession}:${postType}`;

    const cached = this.sessionCache.get(cacheKey);

    if (cached && cached.expiresAt > Date.now()) {
      // Refresh the entry's position in the Map for simple LRU behaviour.
      this.sessionCache.delete(cacheKey);

      this.sessionCache.set(cacheKey, {
        ...cached,
        expiresAt: Date.now() + this.SESSION_TTL,
      });

      return cached.ids;
    }

    const query = this.jobRepository
      .createQueryBuilder('job')
      .orderBy('job.createdAt', 'DESC')
      .addOrderBy('job.id', 'DESC');

    if (postType !== 'all') {
      query.andWhere('job.postType = :postType', { postType });
    }

    const allPosts = await query.getMany();

    const ids = this.buildDiscoveryOrder(
      allPosts,
      cleanSession,
      postType,
    );

    this.sessionCache.set(cacheKey, {
      ids,
      expiresAt: Date.now() + this.SESSION_TTL,
    });

    this.cleanSessionCache();

    return ids;
  }

  private formatPost(post: Job, user?: User) {
    return {
      id: post.id,
      postType: post.postType,
      title: post.title,
      description: post.description,
      organization: post.organization,
      location: post.location,
      salary: post.salary,
      employmentType: post.employmentType,
      email: post.email,
      videoUrl: post.videoUrl,
      cvUrl: post.cvUrl,
      cvOriginalName: post.cvOriginalName,
      skills: post.skills,
      userId: post.userId,
      username: user?.username || post.user?.username || 'Vindarr member',
      avatar:
        user?.avatar ||
        post.user?.avatar ||
        'https://i.pravatar.cc/150',
      createdAt: post.createdAt,
    };
  }

  private async getPostOrFail(id: number): Promise<Job> {
    const post = await this.jobRepository.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!post) {
      throw new NotFoundException('Job or talent post not found.');
    }

    return post;
  }

  private assertOwner(post: Job, userId: number) {
    if (Number(post.userId) !== Number(userId)) {
      throw new ForbiddenException('You cannot manage this post.');
    }
  }

  // =====================================================
  // CREATE JOB OR TALENT POST
  // =====================================================

  async create(
    dto: CreateJobDto,
    userId: number,
    videoUrl: string,
    cvUrl?: string | null,
    cvOriginalName?: string | null,
  ) {
    const user = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const rawPostType = String(dto.postType || '')
  .trim()
  .toLowerCase();

if (rawPostType !== 'job' && rawPostType !== 'talent') {
  throw new BadRequestException('Invalid post type.');
}

const postType: JobPostType = rawPostType;

    const title = String(dto.title || '').trim();
    const description = String(dto.description || '').trim();
    const email = String(dto.email || '').trim().toLowerCase();

    if (!title) {
      throw new BadRequestException('Title is required.');
    }

    if (!description) {
      throw new BadRequestException('Description is required.');
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('A valid contact email is required.');
    }

    if (!videoUrl) {
      throw new BadRequestException(
        'An introduction or job video is required.',
      );
    }

    if (postType === 'talent' && !cvUrl) {
      throw new BadRequestException(
        'A PDF CV is required for talent posts.',
      );
    }

    if (postType === 'job' && cvUrl) {
      throw new BadRequestException(
        'Job listings cannot contain a talent CV.',
      );
    }

    const post = this.jobRepository.create({
      postType,
      title,
      description,
      email,
      videoUrl,

      organization: dto.organization?.trim() || null,
      location: dto.location?.trim() || null,
      salary: dto.salary?.trim() || null,
      employmentType: dto.employmentType?.trim() || null,
      skills: dto.skills?.trim() || null,

      cvUrl: cvUrl || null,
      cvOriginalName: cvOriginalName || null,

      userId,
    });

    const saved = await this.jobRepository.save(post);

    // New posts should appear in newly created discovery sessions.
    this.sessionCache.clear();

    return this.formatPost(saved, user);
  }

  // =====================================================
  // SESSION-BASED DISCOVERY FEED
  // =====================================================

  async findAll(
    page = 1,
    limit = 8,
    postType = 'all',
    sessionId?: string,
  ) {
    page = Math.max(1, Number(page) || 1);
    limit = Math.min(30, Math.max(1, Number(limit) || 8));

    if (!['all', 'job', 'talent'].includes(postType)) {
      throw new BadRequestException('Invalid post type.');
    }

    if (!sessionId) {
      throw new BadRequestException(
        'A discovery session is required. Please refresh the page.',
      );
    }

    const orderedIds = await this.getSessionPostIds(
      sessionId,
      postType,
    );

    const start = (page - 1) * limit;
    const pageIds = orderedIds.slice(start, start + limit);

    if (!pageIds.length) {
      return {
        data: [],
        total: orderedIds.length,
        page,
        limit,
        hasMore: false,
      };
    }

    const fetched = await this.jobRepository.find({
      where: { id: In(pageIds) },
      relations: ['user'],
    });

    const postMap = new Map(
      fetched.map(post => [Number(post.id), post]),
    );

    // Preserve the session's chosen order after the database query.
    const orderedPosts = pageIds
      .map(id => postMap.get(Number(id)))
      .filter((post): post is Job => Boolean(post));

    return {
      data: orderedPosts.map(post => this.formatPost(post)),
      total: orderedIds.length,
      page,
      limit,
      hasMore: start + pageIds.length < orderedIds.length,
    };
  }

  // =====================================================
  // GET CURRENT USER'S POSTS
  // =====================================================

  async findMine(userId: number) {
    const user = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const posts = await this.jobRepository.find({
      where: { userId },
      relations: ['user'],
      order: {
        createdAt: 'DESC',
        id: 'DESC',
      },
    });

    return {
      data: posts.map(post => this.formatPost(post, user)),
      total: posts.length,
    };
  }

  // =====================================================
  // GET ONE POST
  // =====================================================

  async findOne(id: number) {
    const post = await this.getPostOrFail(id);

    return this.formatPost(post);
  }

  // =====================================================
  // SEARCH
  // =====================================================

  async search(query: string, postType = 'all') {
    const cleanQuery = String(query || '').trim();

    if (!cleanQuery) return [];

    if (!['all', 'job', 'talent'].includes(postType)) {
      throw new BadRequestException('Invalid post type.');
    }

    const queryBuilder = this.jobRepository
      .createQueryBuilder('job')
      .leftJoinAndSelect('job.user', 'user')
      .where(
        `(
          job.title ILIKE :search
          OR job.description ILIKE :search
          OR job.organization ILIKE :search
          OR job.location ILIKE :search
          OR job.skills ILIKE :search
        )`,
        { search: `%${cleanQuery}%` },
      );

    if (postType !== 'all') {
      queryBuilder.andWhere('job.postType = :postType', {
        postType,
      });
    }

    const posts = await queryBuilder
      .orderBy('job.createdAt', 'DESC')
      .addOrderBy('job.id', 'DESC')
      .take(30)
      .getMany();

    return posts.map(post => this.formatPost(post));
  }

  // =====================================================
  // EDIT POST DETAILS
  // =====================================================

  async updatePost(
    id: number,
    userId: number,
    dto: Partial<CreateJobDto>,
  ) {
    const post = await this.getPostOrFail(id);

    this.assertOwner(post, userId);

    // Post type, video and CV are deliberately not changed here.
    // This edit screen updates the post's text and contact details.

    if (dto.title !== undefined) {
      const title = String(dto.title || '').trim();

      if (!title) {
        throw new BadRequestException('Title cannot be empty.');
      }

      post.title = title;
    }

    if (dto.description !== undefined) {
      const description = String(dto.description || '').trim();

      if (!description) {
        throw new BadRequestException('Description cannot be empty.');
      }

      post.description = description;
    }

    if (dto.email !== undefined) {
      const email = String(dto.email || '').trim().toLowerCase();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new BadRequestException('Enter a valid contact email.');
      }

      post.email = email;
    }

    if (dto.organization !== undefined) {
      post.organization = String(dto.organization || '').trim() || null;
    }

    if (dto.location !== undefined) {
      post.location = String(dto.location || '').trim() || null;
    }

    if (dto.salary !== undefined) {
      post.salary = String(dto.salary || '').trim() || null;
    }

    if (dto.employmentType !== undefined) {
      post.employmentType =
        String(dto.employmentType || '').trim() || null;
    }

    if (dto.skills !== undefined) {
      post.skills = String(dto.skills || '').trim() || null;
    }

    const saved = await this.jobRepository.save(post);

    return this.formatPost(saved, post.user);
  }

  // =====================================================
  // DELETE POST
  // =====================================================

  async deletePost(id: number, userId: number) {
    const post = await this.jobRepository.findOne({
      where: { id },
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    this.assertOwner(post, userId);

    await this.jobRepository.delete(id);

    // Remove deleted IDs from cached sessions.
    for (const [key, value] of this.sessionCache.entries()) {
      this.sessionCache.set(key, {
        ...value,
        ids: value.ids.filter(postId => Number(postId) !== Number(id)),
      });
    }

    return {
      success: true,
      message: 'Post deleted successfully.',
    };
  }
}
