import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Delete,
  Param,
  UseGuards,
  Req,
  UseInterceptors,
  UploadedFiles,
  Query,
  BadRequestException,
  ParseIntPipe,
} from '@nestjs/common';

import { AuthGuard } from '@nestjs/passport';

import { StoriesService } from './stories.service';

import { CreateStoryDto } from './dto/create-story.dto';

import {
  FileFieldsInterceptor,
} from '@nestjs/platform-express';

import { memoryStorage } from 'multer';

import { v2 as cloudinary } from 'cloudinary';

import * as streamifier from 'streamifier';

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const MAX_VIDEO_SIZE = 100 * 1024 * 1024;

interface UploadedStoryFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

interface StoryUploadFields {
  image?: UploadedStoryFile[];
  video?: UploadedStoryFile[];
}

@Controller('stories')
export class StoriesController {
  constructor(
    private readonly storiesService: StoriesService,
  ) {}

  // =====================================
  // CLOUDINARY UPLOAD
  // =====================================

  private async uploadToCloudinary(
    file: UploadedStoryFile,
    mediaType: 'image' | 'video',
  ): Promise<string> {
    const resourceType =
      mediaType === 'video' ? 'video' : 'image';

    const result: any = await new Promise(
      (resolve, reject) => {
        const uploadStream =
          cloudinary.uploader.upload_stream(
            {
              resource_type: resourceType,
              folder: 'vindarr_stories',
            },
            (error, uploadedResult) => {
              if (error) {
                return reject(error);
              }

              resolve(uploadedResult);
            },
          );

        streamifier
          .createReadStream(file.buffer)
          .pipe(uploadStream);
      },
    );

    if (!result?.secure_url) {
      throw new BadRequestException(
        'Story media upload failed.',
      );
    }

    return result.secure_url;
  }

  // =====================================
  // CREATE STORY
  // =====================================

  @Post()
  @UseGuards(AuthGuard('jwt'))
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image', maxCount: 1 },
        { name: 'video', maxCount: 1 },
      ],
      {
        storage: memoryStorage(),
        limits: {
          fileSize: MAX_VIDEO_SIZE,
          files: 1,
        },
        fileFilter: (_req, file, callback) => {
          const isImage =
            file.mimetype?.startsWith('image/');

          const isVideo =
            file.mimetype?.startsWith('video/');

          if (!isImage && !isVideo) {
            return callback(
              new BadRequestException(
                'Only image and video files are allowed.',
              ),
              false,
            );
          }

          callback(null, true);
        },
      },
    ),
  )
  async create(
    @UploadedFiles() files: StoryUploadFields,
    @Body() dto: CreateStoryDto,
    @Req() req: any,
  ) {
    const imageFile = files?.image?.[0];
    const videoFile = files?.video?.[0];

    if (imageFile && videoFile) {
      throw new BadRequestException(
        'Upload either an image or a video, not both.',
      );
    }

    if (!imageFile && !videoFile) {
      throw new BadRequestException(
        'Choose an image or video for your story.',
      );
    }

    let imageUrl: string | undefined;
    let videoUrl: string | undefined;
    let mediaType: 'image' | 'video';

    if (imageFile) {
      if (imageFile.size > MAX_IMAGE_SIZE) {
        throw new BadRequestException(
          'Images must not exceed 10 MB.',
        );
      }

      mediaType = 'image';

      imageUrl = await this.uploadToCloudinary(
        imageFile,
        'image',
      );
    } else {
      if (!videoFile) {
        throw new BadRequestException(
          'Choose an image or video for your story.',
        );
      }

      mediaType = 'video';

      videoUrl = await this.uploadToCloudinary(
        videoFile,
        'video',
      );
    }

    const userId = Number(
      req.user?.userId ?? req.user?.id,
    );

    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Your login session could not be verified.',
      );
    }

    return this.storiesService.create(
      {
        ...dto,
        imageUrl,
        videoUrl,
        mediaType,
      },
      userId,
    );
  }

  // =====================================
  // GET ALL STORIES
  // =====================================

  @Get()
  async findAll(
    @Req() req: any,
    @Query('page') page = '1',
    @Query('limit') limit = '6',
  ) {
    const currentUserId = Number(
      req.user?.userId ?? req.user?.id,
    ) || undefined;

    return this.storiesService.findAll(
      currentUserId,
      Number(page),
      Number(limit),
    );
  }

  // =====================================
  // DELETE STORY
  // =====================================

  @UseGuards(AuthGuard('jwt'))
  @Delete(':id')
  async deleteStory(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    return this.storiesService.deleteStory(
      id,
      Number(req.user.userId ?? req.user.id),
    );
  }

  // =====================================
  // LIKE STORY
  // =====================================

  @UseGuards(AuthGuard('jwt'))
  @Post(':id/like')
  toggleLike(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    return this.storiesService.toggleLike(
      id,
      Number(req.user.userId ?? req.user.id),
    );
  }

  // =====================================
  // SEARCH STORIES
  // =====================================

  @Get('search')
  async search(
    @Query('q') q = '',
  ) {
    return this.storiesService.search(q);
  }

  // =====================================
  // ADD COMMENT
  // =====================================

  @UseGuards(AuthGuard('jwt'))
  @Post(':id/comments')
  addComment(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { content: string },
    @Req() req: any,
  ) {
    return this.storiesService.addComment(
      id,
      body.content,
      Number(req.user.userId ?? req.user.id),
    );
  }

  // =====================================
  // GET COMMENTS
  // =====================================

  @Get(':id/comments')
  getComments(
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.storiesService.getComments(id);
  }

  // =====================================
  // GET ONE STORY
  // =====================================

  @Get(':id')
  getOne(
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.storiesService.findOne(id);
  }

  // =====================================
  // UPDATE STORY
  // =====================================

  @UseGuards(AuthGuard('jwt'))
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateStoryDto,
    @Req() req: any,
  ) {
    return this.storiesService.update(
      id,
      dto,
      Number(req.user.userId ?? req.user.id),
    );
  }
}