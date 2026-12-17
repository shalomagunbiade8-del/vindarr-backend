
import {
  Controller,
  Post,
  Body,
  Get,
  Param,
  Request,
  UseGuards,
  Delete,
  ParseIntPipe,
} from '@nestjs/common';

import { AuthGuard } from '@nestjs/passport';

import { CommentsService } from './comments.service';
import { CreateCommentDto } from './dto/create-comment.dto';

@Controller('comments')
export class CommentsController {
  constructor(
    private readonly commentsService: CommentsService,
  ) {}

  // =====================================
  // CREATE COMMENT OR REPLY
  // =====================================

  @UseGuards(AuthGuard('jwt'))
  @Post()
  createComment(
    @Body() dto: CreateCommentDto,
    @Request() req,
  ) {
    return this.commentsService.create(
      dto,
      req.user,
    );
  }

  // =====================================
  // GET VIDEO COMMENTS
  // =====================================

  @Get('video/:videoId')
  getVideoComments(
    @Param('videoId', ParseIntPipe) videoId: number,
  ) {
    return this.commentsService.getVideoComments(
      videoId,
    );
  }

  // =====================================
  // GET STORY COMMENTS
  // =====================================

  @Get('story/:storyId')
  getStoryComments(
    @Param('storyId', ParseIntPipe) storyId: number,
  ) {
    return this.commentsService.getStoryComments(
      storyId,
    );
  }

  // =====================================
  // DELETE OWN COMMENT
  // =====================================

  @UseGuards(AuthGuard('jwt'))
  @Delete(':commentId')
  deleteComment(
    @Param('commentId', ParseIntPipe) commentId: number,
    @Request() req,
  ) {
    return this.commentsService.remove(
      commentId,
      req.user,
    );
  }
}
