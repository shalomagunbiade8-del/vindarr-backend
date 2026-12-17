
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import {
  DeepPartial,
  Repository,
} from 'typeorm';

import { Comment } from './comment.entity';
import { CreateCommentDto } from './dto/create-comment.dto';
import { User } from '../users/user.entity';

@Injectable()
export class CommentsService {
  constructor(
    @InjectRepository(Comment)
    private readonly commentRepository: Repository<Comment>,
  ) {}

  // =====================================
  // AUTHENTICATED USER ID
  // =====================================

  private getUserId(user: User | any): number {
    const rawId =
      user?.id ??
      user?.userId ??
      user?.sub;

    const userId = Number(rawId);

    if (!Number.isInteger(userId) || userId <= 0) {
      throw new UnauthorizedException(
        'Authenticated user ID is missing or invalid.',
      );
    }

    return userId;
  }

  // =====================================
  // VALIDATE COMMENT TARGET
  // =====================================

  private validateTarget(
    videoId?: number,
    storyId?: number,
  ): void {
    const hasVideo =
      videoId !== undefined && videoId !== null;

    const hasStory =
      storyId !== undefined && storyId !== null;

    if (!hasVideo && !hasStory) {
      throw new BadRequestException(
        'A videoId or storyId is required.',
      );
    }

    if (hasVideo && hasStory) {
      throw new BadRequestException(
        'A comment cannot belong to both a video and a story.',
      );
    }

    if (
      hasVideo &&
      (!Number.isInteger(videoId) || videoId <= 0)
    ) {
      throw new BadRequestException(
        'Invalid videoId.',
      );
    }

    if (
      hasStory &&
      (!Number.isInteger(storyId) || storyId <= 0)
    ) {
      throw new BadRequestException(
        'Invalid storyId.',
      );
    }
  }

  // =====================================
  // CREATE COMMENT OR REPLY
  // =====================================

  async create(
    dto: CreateCommentDto,
    user: User,
  ): Promise<Comment> {
    const userId = this.getUserId(user);

    const text = String(dto.text || '').trim();

    if (!text) {
      throw new BadRequestException(
        'Comment text is required.',
      );
    }

    if (text.length > 5000) {
      throw new BadRequestException(
        'Comment cannot exceed 5000 characters.',
      );
    }

    const hasVideo =
      dto.videoId !== undefined &&
      dto.videoId !== null;

    const hasStory =
      dto.storyId !== undefined &&
      dto.storyId !== null;

    const videoId = hasVideo
      ? Number(dto.videoId)
      : undefined;

    const storyId = hasStory
      ? Number(dto.storyId)
      : undefined;

    this.validateTarget(videoId, storyId);

    // =================================
    // VALIDATE REPLY PARENT
    // =================================

    let parentId: number | null = null;

    if (
      dto.parentId !== undefined &&
      dto.parentId !== null
    ) {
      parentId = Number(dto.parentId);

      if (
        !Number.isInteger(parentId) ||
        parentId <= 0
      ) {
        throw new BadRequestException(
          'Invalid parentId.',
        );
      }

      const parent = await this.commentRepository.findOne({
        where: {
          id: parentId,
        },
        relations: [
          'video',
          'story',
        ],
      });

      if (!parent) {
        throw new NotFoundException(
          'Parent comment not found.',
        );
      }

      if (parent.isDeleted) {
        throw new BadRequestException(
          'You cannot reply directly to a deleted comment.',
        );
      }

      // Ensure reply belongs to the same video.
      if (videoId !== undefined) {
        if (
          !parent.video ||
          Number(parent.video.id) !== videoId
        ) {
          throw new BadRequestException(
            'Parent comment does not belong to this video.',
          );
        }
      }

      // Ensure reply belongs to the same story.
      if (storyId !== undefined) {
        if (
          !parent.story ||
          Number(parent.story.id) !== storyId
        ) {
          throw new BadRequestException(
            'Parent comment does not belong to this story.',
          );
        }
      }
    }

    // =================================
    // VALIDATE COMMENT TIME
    // =================================

    const time =
      dto.time === undefined || dto.time === null
        ? 0
        : Number(dto.time);

    if (!Number.isFinite(time) || time < 0) {
      throw new BadRequestException(
        'Invalid comment time.',
      );
    }

    // =================================
    // PREPARE COMMENT ENTITY
    // =================================

    const insertData: DeepPartial<Comment> = {
      text,
      time,
      parentId,
      isDeleted: false,
      author: {
        id: userId,
      } as User,
    };

    if (videoId !== undefined) {
      insertData.video = {
        id: videoId,
      } as any;
    }

    if (storyId !== undefined) {
      insertData.story = {
        id: storyId,
      } as any;
    }

    // =================================
    // CREATE AND SAVE SINGLE COMMENT
    // =================================

    const newComment: Comment =
      this.commentRepository.create(
        insertData,
      );

    const result: Comment =
      await this.commentRepository.save(
        newComment,
      );

    // =================================
    // RETURN CREATED COMMENT
    // =================================

    const created = await this.commentRepository.findOne({
      where: {
        id: result.id,
      },
      relations: [
        'author',
        'video',
        'story',
      ],
    });

    if (!created) {
      throw new NotFoundException(
        'Created comment could not be found.',
      );
    }

    return created;
  }

  // =====================================
  // GET VIDEO COMMENTS
  // =====================================

  async getVideoComments(
    videoId: number,
  ): Promise<Comment[]> {
    const id = Number(videoId);

    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException(
        'Invalid videoId.',
      );
    }

    return this.commentRepository.find({
      where: {
        video: {
          id,
        },
      },
      relations: [
        'author',
      ],
      order: {
        id: 'ASC',
      },
    });
  }

  // =====================================
  // GET STORY COMMENTS
  // =====================================

  async getStoryComments(
    storyId: number,
  ): Promise<Comment[]> {
    const id = Number(storyId);

    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException(
        'Invalid storyId.',
      );
    }

    return this.commentRepository.find({
      where: {
        story: {
          id,
        },
      },
      relations: [
        'author',
      ],
      order: {
        id: 'ASC',
      },
    });
  }

  // =====================================
  // GET SINGLE COMMENT
  // =====================================

  async getComment(
    commentId: number,
  ): Promise<Comment> {
    const id = Number(commentId);

    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException(
        'Invalid commentId.',
      );
    }

    const comment = await this.commentRepository.findOne({
      where: {
        id,
      },
      relations: [
        'author',
        'video',
        'story',
      ],
    });

    if (!comment) {
      throw new NotFoundException(
        'Comment not found.',
      );
    }

    return comment;
  }

  // =====================================
  // DELETE OWN COMMENT
  // =====================================

  async remove(
    commentId: number,
    user: User,
  ): Promise<{
    success: boolean;
    message: string;
  }> {
    const id = Number(commentId);
    const userId = this.getUserId(user);

    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException(
        'Invalid commentId.',
      );
    }

    const comment = await this.commentRepository.findOne({
      where: {
        id,
      },
      relations: [
        'author',
      ],
    });

    if (!comment) {
      throw new NotFoundException(
        'Comment not found.',
      );
    }

    // Users can only delete their own comments.
    if (
      !comment.author ||
      Number(comment.author.id) !== userId
    ) {
      throw new BadRequestException(
        'You can only delete your own comment.',
      );
    }

    if (comment.isDeleted) {
      return {
        success: true,
        message: 'Comment has already been deleted.',
      };
    }

    // Soft delete preserves the thread and its replies.
    await this.commentRepository.update(
      {
        id,
      },
      {
        isDeleted: true,
        text: '',
      },
    );

    return {
      success: true,
      message: 'Comment deleted successfully.',
    };
  }
}
