import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';

import {
  InjectRepository,
} from '@nestjs/typeorm';

import {
  Repository,
  ILike,
  In,
} from 'typeorm';

import { Story } from './story.entity';
import { CreateStoryDto } from './dto/create-story.dto';
import { User } from '../users/user.entity';
import { StoryComment } from './story-comment.entity';

interface StorySession {
  orderedIds: number[];
  total: number;
  expiresAt: number;
}

@Injectable()
export class StoriesService {
  private readonly SESSION_TTL = 15 * 60 * 1000;
  private readonly MAX_SESSIONS = 500;

  private readonly discoverySessions =
    new Map<string, StorySession>();

  constructor(
    @InjectRepository(Story)
    private readonly storyRepository: Repository<Story>,

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    @InjectRepository(StoryComment)
    private readonly commentRepository: Repository<StoryComment>,
  ) {}

  // ==========================================
  // SESSION CACHE
  // ==========================================

  private cleanExpiredSessions(): void {
    const now = Date.now();

    for (const [key, session] of this.discoverySessions) {
      if (session.expiresAt <= now) {
        this.discoverySessions.delete(key);
      }
    }

    while (this.discoverySessions.size > this.MAX_SESSIONS) {
      const oldestKey =
        this.discoverySessions.keys().next().value;

      if (!oldestKey) break;

      this.discoverySessions.delete(oldestKey);
    }
  }

  private getSessionKey(session: string): string {
    const clean = String(session || '').trim();

    if (!clean || clean.length > 120) {
      throw new BadRequestException(
        'A valid story discovery session is required.',
      );
    }

    return clean;
  }

  private getCachedSession(
    session: string,
  ): StorySession | null {
    this.cleanExpiredSessions();

    const cached = this.discoverySessions.get(session);

    if (!cached) return null;

    if (cached.expiresAt <= Date.now()) {
      this.discoverySessions.delete(session);
      return null;
    }

    // Refresh expiry when the session is used.
    cached.expiresAt = Date.now() + this.SESSION_TTL;

    // Move the session to the newest position in the Map.
    this.discoverySessions.delete(session);
    this.discoverySessions.set(session, cached);

    return cached;
  }

  private saveSession(
    session: string,
    orderedIds: number[],
  ): StorySession {
    this.cleanExpiredSessions();

    const cached: StorySession = {
      orderedIds: [...orderedIds],
      total: orderedIds.length,
      expiresAt: Date.now() + this.SESSION_TTL,
    };

    // Refresh the insertion order.
    this.discoverySessions.delete(session);
    this.discoverySessions.set(session, cached);

    this.cleanExpiredSessions();

    return cached;
  }

  // ==========================================
  // RANDOMIZATION HELPERS
  // ==========================================

  private createSessionSeed(session: string): number {
    let hash = 2166136261;

    for (let i = 0; i < session.length; i++) {
      hash ^= session.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
  }

  private createRandomGenerator(seed: number): () => number {
    let state = seed >>> 0;

    return () => {
      state += 0x6D2B79F5;

      let value = state;

      value = Math.imul(
        value ^ (value >>> 15),
        value | 1,
      );

      value ^= value + Math.imul(
        value ^ (value >>> 7),
        value | 61,
      );

      return (
        (value ^ (value >>> 14)) >>> 0
      ) / 4294967296;
    };
  }

  private shuffleArray<T>(
    items: T[],
    seed: number,
  ): T[] {
    const result = [...items];
    const random = this.createRandomGenerator(seed);

    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));

      [result[i], result[j]] = [
        result[j],
        result[i],
      ];
    }

    return result;
  }

  // ==========================================
  // BUILD DISCOVERY ORDER
  // Approximately 30% recent / 70% older
  // ==========================================

  private buildDiscoveryOrder(
    recentIds: number[],
    olderIds: number[],
  ): number[] {
    const result: number[] = [];

    let recentIndex = 0;
    let olderIndex = 0;

    while (
      recentIndex < recentIds.length ||
      olderIndex < olderIds.length
    ) {
      const nextRecentRatio =
        (recentIndex + 1) / (result.length + 1);

      const shouldUseRecent =
        recentIndex < recentIds.length &&
        (
          olderIndex >= olderIds.length ||
          nextRecentRatio <= 0.3
        );

      if (shouldUseRecent) {
        result.push(recentIds[recentIndex]);
        recentIndex++;
      } else if (olderIndex < olderIds.length) {
        result.push(olderIds[olderIndex]);
        olderIndex++;
      } else if (recentIndex < recentIds.length) {
        result.push(recentIds[recentIndex]);
        recentIndex++;
      }
    }

    return result;
  }

  // ==========================================
  // GENERATE A NEW SESSION ORDER
  // ==========================================

  private async createDiscoveryOrder(
    session: string,
  ): Promise<number[]> {
    const rawStories = await this.storyRepository
      .createQueryBuilder('story')
      .select('story.id', 'id')
      .addSelect('story.createdAt', 'createdAt')
      .orderBy('story.id', 'ASC')
      .getRawMany();

    if (!rawStories.length) {
      return [];
    }

    const recentSince = new Date(
      Date.now() - 3 * 24 * 60 * 60 * 1000,
    );

    const recentIds: number[] = [];
    const olderIds: number[] = [];

    for (const item of rawStories) {
      const id = Number(item.id);
      const createdAt = new Date(item.createdAt);

      if (!Number.isInteger(id) || id <= 0) {
        continue;
      }

      if (
        !Number.isNaN(createdAt.getTime()) &&
        createdAt >= recentSince
      ) {
        recentIds.push(id);
      } else {
        olderIds.push(id);
      }
    }

    const seed = this.createSessionSeed(session);

    const shuffledRecent = this.shuffleArray(
      recentIds,
      seed ^ 0x12345678,
    );

    const shuffledOlder = this.shuffleArray(
      olderIds,
      seed ^ 0x87654321,
    );

    return this.buildDiscoveryOrder(
      shuffledRecent,
      shuffledOlder,
    );
  }

  // ==========================================
  // STORY RESPONSE FORMAT
  // ==========================================

  private formatStory(
    story: Story,
    currentUserId?: number,
  ) {
    const likedBy = Array.isArray(story.likedBy)
      ? story.likedBy.map(Number)
      : [];

    return {
      id: story.id,
      title: story.title,
      content: story.content,

      imageUrl: story.imageUrl || null,
      videoUrl: story.videoUrl || null,

      mediaType:
        story.mediaType ||
        (story.videoUrl ? 'video' : 'image'),

      avatar:
        story.avatar ||
        story.user?.avatar ||
        'https://i.pravatar.cc/150',

      createdAt: story.createdAt,

      author: story.user?.username || 'User',
      username: story.user?.username || 'User',

      likesCount: likedBy.length,

      isLiked: currentUserId
        ? likedBy.includes(Number(currentUserId))
        : false,

      userId: story.userId,
    };
  }

  // ==========================================
  // CREATE STORY
  // ==========================================

  async create(
    dto: CreateStoryDto,
    userId: number,
  ) {
    const user = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const title = String(dto.title || '').trim();
    const content = String(dto.content || '').trim();

    if (!title) {
      throw new BadRequestException(
        'Story title is required.',
      );
    }

    if (!content) {
      throw new BadRequestException(
        'Story content is required.',
      );
    }

    const imageUrl = dto.imageUrl || null;
    const videoUrl = dto.videoUrl || null;

    if (!imageUrl && !videoUrl) {
      throw new BadRequestException(
        'An image or video is required.',
      );
    }

    if (imageUrl && videoUrl) {
      throw new BadRequestException(
        'A story can contain either an image or a video, not both.',
      );
    }

    const mediaType: 'image' | 'video' =
      videoUrl ? 'video' : 'image';

    const story = this.storyRepository.create({
      title,
      content,
      imageUrl,
      videoUrl,
      mediaType,
      userId,
      avatar: user.avatar || 'https://i.pravatar.cc/150',
      likedBy: [],
    });

    const savedStory =
      await this.storyRepository.save(story);

    return this.findOne(savedStory.id, userId);
  }

  // ==========================================
  // GET ALL STORIES
  // GET /stories
  // SESSION-BASED DISCOVERY
  // ==========================================

  async findAll(
    currentUserId?: number,
    page = 1,
    limit = 6,
    session = '',
  ) {
    page = Math.max(1, Math.floor(Number(page) || 1));

    limit = Math.min(
      30,
      Math.max(1, Math.floor(Number(limit) || 6)),
    );

    const sessionKey = this.getSessionKey(session);

    // Reuse the exact order created for this session.
    let cached = this.getCachedSession(sessionKey);

    if (!cached) {
      const orderedIds =
        await this.createDiscoveryOrder(sessionKey);

      cached = this.saveSession(
        sessionKey,
        orderedIds,
      );
    }

    const orderedIds = cached.orderedIds;

    const skip = (page - 1) * limit;

    const pageIds = orderedIds.slice(
      skip,
      skip + limit,
    );

    if (!pageIds.length) {
      return {
        data: [],
        total: cached.total,
        page,
        limit,
        hasMore: false,
      };
    }

    const foundStories = await this.storyRepository.find({
      where: {
        id: In(pageIds),
      },
      relations: ['user'],
    });

    const storyMap = new Map<number, Story>(
      foundStories.map(story => [
        Number(story.id),
        story,
      ]),
    );

    // Restore the exact session order.
    const orderedStories = pageIds
      .map(id => storyMap.get(Number(id)))
      .filter((story): story is Story => !!story);

    return {
      data: orderedStories.map(story =>
        this.formatStory(story, currentUserId),
      ),

      total: cached.total,
      page,
      limit,

      hasMore: skip + pageIds.length < cached.total,
    };
  }

  // ==========================================
  // GET MY STORIES
  // GET /stories/mine
  // ==========================================

  async findMine(
    userId: number,
    page = 1,
    limit = 12,
  ) {
    if (
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
      throw new BadRequestException(
        'Invalid user account.',
      );
    }

    page = Math.max(1, Math.floor(Number(page) || 1));

    limit = Math.min(
      30,
      Math.max(1, Math.floor(Number(limit) || 12)),
    );

    const skip = (page - 1) * limit;

    const [stories, total] =
      await this.storyRepository.findAndCount({
        where: { userId },

        relations: ['user'],

        order: {
          createdAt: 'DESC',
          id: 'DESC',
        },

        skip,
        take: limit,
      });

    return {
      data: stories.map(story =>
        this.formatStory(story, userId),
      ),

      total,
      page,
      limit,

      hasMore: skip + stories.length < total,
    };
  }

  // ==========================================
  // GET ONE STORY
  // ==========================================

  async findOne(
    id: number,
    currentUserId?: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    return this.formatStory(story, currentUserId);
  }

  // ==========================================
  // DELETE STORY
  // ==========================================

  async deleteStory(
    id: number,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: { id },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    if (Number(story.userId) !== Number(userId)) {
      throw new ForbiddenException(
        'You cannot delete this story.',
      );
    }

    await this.storyRepository.delete(id);

    // Remove deleted story IDs from cached sessions.
    for (const cached of this.discoverySessions.values()) {
      cached.orderedIds =
        cached.orderedIds.filter(storyId => storyId !== id);

      cached.total = cached.orderedIds.length;
    }

    return {
      message: 'Story deleted successfully.',
    };
  }

  // ==========================================
  // LIKE / UNLIKE STORY
  // ==========================================

  async toggleLike(
    storyId: number,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: { id: storyId },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    const likedBy = Array.isArray(story.likedBy)
      ? story.likedBy.map(Number)
      : [];

    const alreadyLiked = likedBy.includes(Number(userId));

    story.likedBy = alreadyLiked
      ? likedBy.filter(id => id !== Number(userId))
      : [...likedBy, Number(userId)];

    await this.storyRepository.save(story);

    return {
      liked: !alreadyLiked,
      likesCount: story.likedBy.length,
    };
  }

  // ==========================================
  // SEARCH STORIES
  // ==========================================

  async search(query: string) {
    const cleanQuery = String(query || '').trim();

    if (!cleanQuery) {
      return [];
    }

    const stories = await this.storyRepository.find({
      where: [
        {
          title: ILike(`%${cleanQuery}%`),
        },
        {
          content: ILike(`%${cleanQuery}%`),
        },
      ],

      relations: ['user'],

      order: {
        createdAt: 'DESC',
        id: 'DESC',
      },

      take: 20,
    });

    return stories.map(story =>
      this.formatStory(story),
    );
  }

  // ==========================================
  // UPDATE STORY
  // PATCH /stories/:id
  // ==========================================

  async update(
    id: number,
    dto: Partial<CreateStoryDto>,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: { id },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    if (Number(story.userId) !== Number(userId)) {
      throw new ForbiddenException(
        'You cannot update this story.',
      );
    }

    if (dto.title !== undefined) {
      const title = String(dto.title).trim();

      if (!title) {
        throw new BadRequestException(
          'Story title cannot be empty.',
        );
      }

      story.title = title;
    }

    if (dto.content !== undefined) {
      const content = String(dto.content).trim();

      if (!content) {
        throw new BadRequestException(
          'Story content cannot be empty.',
        );
      }

      story.content = content;
    }

    if (dto.imageUrl !== undefined) {
      story.imageUrl = dto.imageUrl || null;
    }

    if (dto.videoUrl !== undefined) {
      story.videoUrl = dto.videoUrl || null;
    }

    if (story.imageUrl && story.videoUrl) {
      throw new BadRequestException(
        'A story can contain either an image or a video, not both.',
      );
    }

    if (!story.imageUrl && !story.videoUrl) {
      throw new BadRequestException(
        'A story must contain an image or video.',
      );
    }

    // Keep the media type consistent with the saved media.
    story.mediaType = story.videoUrl ? 'video' : 'image';

    await this.storyRepository.save(story);

    return this.findOne(id, userId);
  }

  // ==========================================
  // ADD COMMENT
  // ==========================================

  async addComment(
    storyId: number,
    content: string,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: { id: storyId },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    const user = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const cleanContent = String(content || '').trim();

    if (!cleanContent) {
      throw new BadRequestException(
        'Comment cannot be empty.',
      );
    }

    const comment = this.commentRepository.create({
      content: cleanContent,
      story,
      user,
    });

    return this.commentRepository.save(comment);
  }

  // ==========================================
  // GET COMMENTS
  // ==========================================

  async getComments(storyId: number) {
    const story = await this.storyRepository.findOne({
      where: { id: storyId },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    return this.commentRepository.find({
      where: {
        story: {
          id: storyId,
        },
      },

      relations: ['user'],

      order: {
        createdAt: 'DESC',
      },
    });
  }
}