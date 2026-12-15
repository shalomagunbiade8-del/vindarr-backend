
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

@Injectable()
export class StoriesService {
  constructor(
    @InjectRepository(Story)
    private storyRepository: Repository<Story>,

    @InjectRepository(User)
    private userRepository: Repository<User>,

    @InjectRepository(StoryComment)
    private commentRepository: Repository<StoryComment>,
  ) {}

  // ==========================================
  // SESSION RANDOMIZATION HELPERS
  // ==========================================

  /**
   * Converts a session string into a numeric seed.
   * The same session string always produces the
   * same seed.
   */
  private createSessionSeed(session: string): number {
    let hash = 2166136261;

    for (let i = 0; i < session.length; i++) {
      hash ^= session.charCodeAt(i);

      hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
  }

  /**
   * Deterministic random generator.
   * This ensures the same session produces
   * the same story ordering.
   */
  private createRandomGenerator(seed: number) {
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

  /**
   * Deterministically shuffles an array.
   */
  private shuffleArray<T>(
    items: T[],
    seed: number,
  ): T[] {
    const result = [...items];

    const random = this.createRandomGenerator(seed);

    for (
      let i = result.length - 1;
      i > 0;
      i--
    ) {
      const j = Math.floor(
        random() * (i + 1),
      );

      [
        result[i],
        result[j],
      ] = [
        result[j],
        result[i],
      ];
    }

    return result;
  }

  /**
   * Builds a complete discovery sequence.
   *
   * Approximately:
   * 30% recent stories
   * 70% older stories
   *
   * The resulting sequence is stable for
   * the supplied session.
   */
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
      const nextPosition = result.length + 1;

      const shouldUseRecent =
        recentIndex < recentIds.length &&
        (
          olderIndex >= olderIds.length ||
          recentIndex + 1 <= nextPosition * 0.3
        );

      if (shouldUseRecent) {
        result.push(
          recentIds[recentIndex],
        );

        recentIndex++;
      } else if (
        olderIndex < olderIds.length
      ) {
        result.push(
          olderIds[olderIndex],
        );

        olderIndex++;
      } else if (
        recentIndex < recentIds.length
      ) {
        result.push(
          recentIds[recentIndex],
        );

        recentIndex++;
      }
    }

    return result;
  }

  // ==========================================
  // STORY RESPONSE FORMAT
  // ==========================================

  private formatStory(
    story: Story,
    currentUserId?: number,
  ) {
    return {
      id: story.id,

      title: story.title,

      content: story.content,

      imageUrl: story.imageUrl || null,

      videoUrl: story.videoUrl || null,

      mediaType: story.mediaType || 'image',

      avatar:
        story.avatar ||
        story.user?.avatar ||
        'https://i.pravatar.cc/150',

      createdAt: story.createdAt,

      author: story.user?.username || 'User',

      username: story.user?.username || 'User',

      likesCount: story.likedBy?.length || 0,

      isLiked: currentUserId
        ? story.likedBy?.includes(currentUserId) || false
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
      where: {
        id: userId,
      },
    });

    if (!user) {
      throw new NotFoundException(
        'User not found.',
      );
    }

    const title = String(
      dto.title || '',
    ).trim();

    const content = String(
      dto.content || '',
    ).trim();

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

    const imageUrl: string | null =
      dto.imageUrl || null;

    const videoUrl: string | null =
      dto.videoUrl || null;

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

      avatar:
        user.avatar ||
        'https://i.pravatar.cc/150',

      likedBy: [],
    });

    const savedStory =
      await this.storyRepository.save(story);

    return this.storyRepository.findOne({
      where: {
        id: savedStory.id,
      },
      relations: ['user'],
    });
  }

  // ==========================================
  // GET ALL STORIES
  // SESSION-BASED DISCOVERY
  // ==========================================

  async findAll(
    currentUserId?: number,
    page = 1,
    limit = 6,
    session = 'vindarr-default',
  ) {
    page = Math.max(
      1,
      Number(page) || 1,
    );

    limit = Math.min(
      30,
      Math.max(
        1,
        Number(limit) || 6,
      ),
    );

    session = String(
      session || 'vindarr-default',
    ).slice(0, 120);

    // ----------------------------------------
    // GET ALL STORY IDS
    // ----------------------------------------

    const rawStories = await this.storyRepository
      .createQueryBuilder('story')
      .select('story.id', 'id')
      .addSelect('story.createdAt', 'createdAt')
      .orderBy('story.id', 'ASC')
      .getRawMany();

    const total = rawStories.length;

    if (total === 0) {
      return {
        data: [],
        total: 0,
        page,
        limit,
        hasMore: false,
      };
    }

    // ----------------------------------------
    // RECENT STORY WINDOW
    // ----------------------------------------

    const recentSince = new Date(
      Date.now() -
      3 * 24 * 60 * 60 * 1000,
    );

    const recentIds: number[] = [];

    const olderIds: number[] = [];

    for (const item of rawStories) {
      const id = Number(item.id);

      const createdAt = new Date(
        item.createdAt,
      );

      if (
        createdAt >= recentSince
      ) {
        recentIds.push(id);
      } else {
        olderIds.push(id);
      }
    }

    // ----------------------------------------
    // SESSION SEEDS
    // ----------------------------------------

    const sessionSeed =
      this.createSessionSeed(session);

    // Recent and older stories are shuffled
    // independently.

    const shuffledRecent =
      this.shuffleArray(
        recentIds,
        sessionSeed ^ 0x12345678,
      );

    const shuffledOlder =
      this.shuffleArray(
        olderIds,
        sessionSeed ^ 0x87654321,
      );

    // ----------------------------------------
    // BUILD COMPLETE FEED ORDER
    // ----------------------------------------

    const orderedIds =
      this.buildDiscoveryOrder(
        shuffledRecent,
        shuffledOlder,
      );

    // ----------------------------------------
    // PAGINATION
    // ----------------------------------------

    const skip =
      (page - 1) * limit;

    const pageIds =
      orderedIds.slice(
        skip,
        skip + limit,
      );

    if (pageIds.length === 0) {
      return {
        data: [],
        total,
        page,
        limit,
        hasMore: false,
      };
    }

    // ----------------------------------------
    // FETCH STORIES FOR THIS PAGE
    // ----------------------------------------

    const stories =
      await this.storyRepository.find({
        where: {
          id: In(pageIds),
        },

        relations: ['user'],
      });

    // ----------------------------------------
    // RESTORE DISCOVERY ORDER
    // ----------------------------------------

    const storyMap = new Map(
      stories.map(story => [
        story.id,
        story,
      ]),
    );

    const orderedStories = pageIds
      .map(id => storyMap.get(id))
      .filter(
        (story): story is Story => !!story,
      );

    // ----------------------------------------
    // RESPONSE
    // ----------------------------------------

    return {
      data: orderedStories.map(
        story => this.formatStory(
          story,
          currentUserId,
        ),
      ),

      total,

      page,

      limit,

      hasMore:
        skip + orderedStories.length < total,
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

    page = Math.max(
      1,
      Number(page) || 1,
    );

    limit = Math.min(
      30,
      Math.max(
        1,
        Number(limit) || 12,
      ),
    );

    const skip =
      (page - 1) * limit;

    const [stories, total] =
      await this.storyRepository.findAndCount({
        where: {
          userId,
        },

        relations: ['user'],

        order: {
          createdAt: 'DESC',
          id: 'DESC',
        },

        skip,

        take: limit,
      });

    return {
      data: stories.map(
        story => this.formatStory(
          story,
          userId,
        ),
      ),

      total,

      page,

      limit,

      hasMore:
        skip + stories.length < total,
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
      where: {
        id,
      },

      relations: ['user'],
    });

    if (!story) {
      throw new NotFoundException(
        'Story not found.',
      );
    }

    return this.formatStory(
      story,
      currentUserId,
    );
  }

  // ==========================================
  // DELETE STORY
  // ==========================================

  async deleteStory(
    id: number,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: {
        id,
      },
    });

    if (!story) {
      throw new NotFoundException(
        'Story not found.',
      );
    }

    if (Number(story.userId) !== Number(userId)) {
      throw new ForbiddenException(
        'You cannot delete this story.',
      );
    }

    await this.storyRepository.delete(id);

    return {
      message: 'Story deleted successfully',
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
      where: {
        id: storyId,
      },
    });

    if (!story) {
      throw new NotFoundException(
        'Story not found.',
      );
    }

    if (!story.likedBy) {
      story.likedBy = [];
    }

    const alreadyLiked =
      story.likedBy.includes(userId);

    if (alreadyLiked) {
      story.likedBy =
        story.likedBy.filter(
          id => id !== userId,
        );
    } else {
      story.likedBy.push(userId);
    }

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
    const cleanQuery = String(
      query || '',
    ).trim();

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

    return stories.map(
      story => this.formatStory(story),
    );
  }

  // ==========================================
  // UPDATE STORY
  // ==========================================

  async update(
    id: number,
    dto: CreateStoryDto,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: {
        id,
      },
    });

    if (!story) {
      throw new NotFoundException(
        'Story not found.',
      );
    }

    if (Number(story.userId) !== Number(userId)) {
      throw new ForbiddenException(
        'You cannot update this story.',
      );
    }

    // ----------------------------------------
    // UPDATE TITLE
    // ----------------------------------------

    if (dto.title !== undefined) {
      const title = String(
        dto.title,
      ).trim();

      if (!title) {
        throw new BadRequestException(
          'Story title cannot be empty.',
        );
      }

      story.title = title;
    }

    // ----------------------------------------
    // UPDATE CONTENT
    // ----------------------------------------

    if (dto.content !== undefined) {
      const content = String(
        dto.content,
      ).trim();

      if (!content) {
        throw new BadRequestException(
          'Story content cannot be empty.',
        );
      }

      story.content = content;
    }

    // ----------------------------------------
    // UPDATE MEDIA URLS
    // ----------------------------------------

    if (dto.imageUrl !== undefined) {
      story.imageUrl =
        dto.imageUrl || null;
    }

    if (dto.videoUrl !== undefined) {
      story.videoUrl =
        dto.videoUrl || null;
    }

    // ----------------------------------------
    // UPDATE MEDIA TYPE
    // ----------------------------------------

    if (dto.mediaType !== undefined) {
      story.mediaType = dto.mediaType;
    } else if (dto.videoUrl) {
      story.mediaType = 'video';
    } else if (dto.imageUrl) {
      story.mediaType = 'image';
    }

    // ----------------------------------------
    // VALIDATE MEDIA
    // ----------------------------------------

    if (
      story.imageUrl &&
      story.videoUrl
    ) {
      throw new BadRequestException(
        'A story can contain either an image or a video, not both.',
      );
    }

    if (
      !story.imageUrl &&
      !story.videoUrl
    ) {
      throw new BadRequestException(
        'A story must contain an image or video.',
      );
    }

    if (
      story.videoUrl &&
      story.mediaType !== 'video'
    ) {
      story.mediaType = 'video';
    }

    if (
      story.imageUrl &&
      story.mediaType !== 'image'
    ) {
      story.mediaType = 'image';
    }

    const updatedStory =
      await this.storyRepository.save(story);

    return this.storyRepository.findOne({
      where: {
        id: updatedStory.id,
      },

      relations: ['user'],
    });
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
      where: {
        id: storyId,
      },
    });

    if (!story) {
      throw new NotFoundException(
        'Story not found.',
      );
    }

    const user = await this.userRepository.findOne({
      where: {
        id: userId,
      },
    });

    if (!user) {
      throw new NotFoundException(
        'User not found.',
      );
    }

    const cleanContent = String(
      content || '',
    ).trim();

    if (!cleanContent) {
      throw new BadRequestException(
        'Comment cannot be empty.',
      );
    }

    const comment =
      this.commentRepository.create({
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
      where: {
        id: storyId,
      },
    });

    if (!story) {
      throw new NotFoundException(
        'Story not found.',
      );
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
