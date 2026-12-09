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

  // =====================================
  // CREATE STORY
  // =====================================

  async create(dto: CreateStoryDto, userId: number) {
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
      avatar: user.avatar || 'https://i.pravatar.cc/150',
    });

    return this.storyRepository.save(story);
  }

  // =====================================
  // GET ALL STORIES
  // =====================================

  async findAll(
    currentUserId?: number,
    page = 1,
    limit = 6,
  ) {
    page = Math.max(1, Number(page) || 1);

    limit = Math.min(
      30,
      Math.max(1, Number(limit) || 6),
    );

    const [stories, total] =
      await this.storyRepository.findAndCount({
        relations: ['user'],
        order: {
          createdAt: 'DESC',
          id: 'DESC',
        },
        skip: (page - 1) * limit,
        take: limit,
      });

    return {
      data: stories.map(story => ({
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
      })),

      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  }

  // =====================================
  // GET ONE STORY
  // =====================================

  async findOne(id: number) {
    const story = await this.storyRepository.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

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
      username: story.user?.username || 'User',
      userId: story.userId,
      likesCount: story.likedBy?.length || 0,
    };
  }

  // =====================================
  // DELETE STORY
  // =====================================

  async deleteStory(id: number, userId: number) {
    const story = await this.storyRepository.findOne({
      where: { id },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    if (story.userId !== userId) {
      throw new ForbiddenException(
        'You cannot delete this story.',
      );
    }

    await this.storyRepository.delete(id);

    return {
      message: 'Story deleted successfully',
    };
  }

  // =====================================
  // LIKE / UNLIKE STORY
  // =====================================

  async toggleLike(storyId: number, userId: number) {
    const story = await this.storyRepository.findOne({
      where: { id: storyId },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    if (!story.likedBy) {
      story.likedBy = [];
    }

    const alreadyLiked =
      story.likedBy.includes(userId);

    if (alreadyLiked) {
      story.likedBy = story.likedBy.filter(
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

  // =====================================
  // SEARCH STORIES
  // =====================================

  async search(query: string) {
    const cleanQuery = String(query || '').trim();

    if (!cleanQuery) {
      return [];
    }

    const stories = await this.storyRepository.find({
      where: [
        { title: ILike(`%${cleanQuery}%`) },
        { content: ILike(`%${cleanQuery}%`) },
      ],
      relations: ['user'],
      order: {
        createdAt: 'DESC',
      },
      take: 20,
    });

    return stories.map(story => ({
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

      username: story.user?.username || 'User',
      createdAt: story.createdAt,
      likesCount: story.likedBy?.length || 0,
    }));
  }

  // =====================================
  // UPDATE STORY
  // =====================================

  async update(
    id: number,
    dto: CreateStoryDto,
    userId: number,
  ) {
    const story = await this.storyRepository.findOne({
      where: { id },
    });

    if (!story) {
      throw new NotFoundException('Story not found.');
    }

    if (story.userId !== userId) {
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

    if (dto.mediaType !== undefined) {
      story.mediaType = dto.mediaType;
    } else if (dto.videoUrl) {
      story.mediaType = 'video';
    } else if (dto.imageUrl) {
      story.mediaType = 'image';
    }

    if (story.imageUrl && story.videoUrl) {
      throw new BadRequestException(
        'A story can contain either an image or a video, not both.',
      );
    }

    return this.storyRepository.save(story);
  }

  // =====================================
  // ADD COMMENT
  // =====================================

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

  // =====================================
  // GET COMMENTS
  // =====================================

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