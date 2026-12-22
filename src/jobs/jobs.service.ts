import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  GoneException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';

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

  private cleanSessionCache(): void {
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

    if (
      !clean ||
      clean.length < 8 ||
      clean.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(clean)
    ) {
      throw new BadRequestException('Invalid discovery session.');
    }

    return clean;
  }

  private normalizePostType(value: string): string {
    const type = String(value || 'all').trim().toLowerCase();

    if (!['all', 'job', 'talent'].includes(type)) {
      throw new BadRequestException('Invalid post type.');
    }

    return type;
  }

  private normalizeWebsite(value?: string | null): string | null {
    const input = String(value || '').trim();

    if (!input) return null;

    if (input.length > 2048) {
      throw new BadRequestException('Website URL is too long.');
    }

    const candidate = /^https?:\/\//i.test(input)
      ? input
      : `https://${input}`;

    let parsed: URL;

    try {
      parsed = new URL(candidate);
    } catch {
      throw new BadRequestException('Enter a valid website URL.');
    }

    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      throw new BadRequestException('Enter a valid website URL.');
    }

    return parsed.toString();
  }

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
   * Interleaves recent and older posts using an approximately
   * 30% recent / 70% older distribution.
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

      const nextRecentRatio = (recentIndex + 1) / 0.3;
      const nextOlderRatio = (olderIndex + 1) / 0.7;

      if (
        recentIndex + olderIndex === 0 ||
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

  /**
   * Never return a Cloudinary CV URL to the public frontend.
   * CV access is provided through the authenticated controller route.
   */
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
      website: post.website,
      videoUrl: post.videoUrl,

      hasCv: post.postType === 'talent'
        ? Boolean(post.cvPublicId || post.cvUrl)
        : false,

      cvOriginalName: post.cvOriginalName || null,

      skills: post.skills,
      userId: post.userId,
      username:
        user?.username ||
        post.user?.username ||
        'Vindarr member',
      avatar:
        user?.avatar ||
        post.user?.avatar ||
        'https://i.pravatar.cc/150',
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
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

  private assertOwner(post: Job, userId: number): void {
    if (Number(post.userId) !== Number(userId)) {
      throw new ForbiddenException('You cannot manage this post.');
    }
  }

  // =====================================================
  // PROTECTED CV METADATA
  // =====================================================

  async getCvForViewer(id: number) {
    const post = await this.getPostOrFail(id);

    if (post.postType !== 'talent') {
      throw new NotFoundException('This post does not have a CV.');
    }

    if (!post.cvPublicId) {
      if (post.cvUrl) {
        throw new GoneException(
          'This CV was uploaded using the old public storage method. The owner must upload it again to enable protected viewing.',
        );
      }

      throw new NotFoundException('CV not found.');
    }

    return {
      publicId: post.cvPublicId,
      originalName: post.cvOriginalName || `vindarr-cv-${post.id}.pdf`,
    };
  }

  // =====================================================
  // CREATE JOB OR TALENT POST
  // =====================================================

  async create(
    dto: CreateJobDto,
    userId: number,
    videoUrl: string,
    cvPublicId?: string | null,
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

    if (title.length > 180) {
      throw new BadRequestException('Title is too long.');
    }

    if (!description) {
      throw new BadRequestException('Description is required.');
    }

    if (description.length > 10000) {
      throw new BadRequestException('Description is too long.');
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('A valid contact email is required.');
    }

    if (!videoUrl) {
      throw new BadRequestException(
        'An introduction or job video is required.',
      );
    }

    if (postType === 'talent' && !cvPublicId) {
      throw new BadRequestException(
        'A PDF CV is required for talent posts.',
      );
    }

    if (postType === 'job' && cvPublicId) {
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

      organization: String(dto.organization || '').trim() || null,
      location: String(dto.location || '').trim() || null,
      salary: String(dto.salary || '').trim() || null,
      employmentType: String(dto.employmentType || '').trim() || null,
      skills: String(dto.skills || '').trim() || null,

      website: this.normalizeWebsite(dto.website),

      cvPublicId: cvPublicId || null,
      cvUrl: null,
      cvOriginalName: cvPublicId
        ? String(cvOriginalName || 'CV.pdf').slice(0, 255)
        : null,

      userId,
    });

    const saved = await this.jobRepository.save(post);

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

    const cleanType = this.normalizePostType(postType);

    if (!sessionId) {
      throw new BadRequestException(
        'A discovery session is required. Please refresh the page.',
      );
    }

    const orderedIds = await this.getSessionPostIds(
      sessionId,
      cleanType,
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
  // CURRENT USER'S POSTS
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
    const cleanType = this.normalizePostType(postType);

    if (!cleanQuery) return [];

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

    if (cleanType !== 'all') {
      queryBuilder.andWhere('job.postType = :postType', {
        postType: cleanType,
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

    if (dto.title !== undefined) {
      const title = String(dto.title || '').trim();

      if (!title) {
        throw new BadRequestException('Title cannot be empty.');
      }

      if (title.length > 180) {
        throw new BadRequestException('Title is too long.');
      }

      post.title = title;
    }

    if (dto.description !== undefined) {
      const description = String(dto.description || '').trim();

      if (!description) {
        throw new BadRequestException('Description cannot be empty.');
      }

      if (description.length > 10000) {
        throw new BadRequestException('Description is too long.');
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
      post.organization =
        String(dto.organization || '').trim() || null;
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

    if (dto.website !== undefined) {
      post.website = this.normalizeWebsite(dto.website);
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

    for (const [key, value] of this.sessionCache.entries()) {
      this.sessionCache.set(key, {
        ...value,
        ids: value.ids.filter(
          postId => Number(postId) !== Number(id),
        ),
      });
    }

    return {
      success: true,
      message: 'Post deleted successfully.',
    };
  }
}