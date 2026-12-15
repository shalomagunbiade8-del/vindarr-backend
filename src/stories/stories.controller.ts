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
  UnauthorizedException,
  InternalServerErrorException,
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

// ==========================================
// UPLOAD LIMITS
// ==========================================

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const MAX_VIDEO_SIZE = 100 * 1024 * 1024;

// ==========================================
// UPLOAD TYPES
// ==========================================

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

// ==========================================
// OPTIONAL JWT GUARD
// Allows public browsing while recognizing
// a valid logged-in user when a token exists.
// ==========================================

class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(
    err: any,
    user: any,
    _info: any,
  ) {
    // Public browsing should continue even if
    // no token was supplied or a token is invalid.
    if (err || !user) {
      return null;
    }

    return user;
  }
}

// ==========================================
// STORIES CONTROLLER
// ==========================================

@Controller('stories')
export class StoriesController {
  constructor(
    private readonly storiesService: StoriesService,
  ) {}

  // ==========================================
  // GET AUTHENTICATED USER ID
  // ==========================================

  private getUserId(req: any): number {
    const userId = Number(
      req.user?.userId ?? req.user?.id,
    );

    if (
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
      throw new UnauthorizedException(
        'Your login session could not be verified. Please log in again.',
      );
    }

    return userId;
  }

  // ==========================================
  // CLOUDINARY UPLOAD
  // ==========================================

  private async uploadToCloudinary(
    file: UploadedStoryFile,
    mediaType: 'image' | 'video',
  ): Promise<string> {
    const resourceType =
      mediaType === 'video' ? 'video' : 'image';

    try {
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
        throw new Error('Cloudinary did not return a secure URL.');
      }

      return result.secure_url;

    } catch (error) {
      console.error('Story media upload failed:', error);

      throw new InternalServerErrorException(
        'Unable to upload story media. Please try again.',
      );
    }
  }

  // ==========================================
  // CREATE STORY
  // POST /stories
  // ==========================================

  @Post()
  @UseGuards(AuthGuard('jwt'))
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        {
          name: 'image',
          maxCount: 1,
        },
        {
          name: 'video',
          maxCount: 1,
        },
      ],
      {
        storage: memoryStorage(),

        limits: {
          // Multer applies one limit to all fields.
          // The image-specific limit is checked below.
          fileSize: MAX_VIDEO_SIZE,
          files: 1,
        },

        fileFilter: (
          _req,
          file,
          callback,
        ) => {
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
    @UploadedFiles()
    files: StoryUploadFields,

    @Body()
    dto: CreateStoryDto,

    @Req()
    req: any,
  ) {
    // Validate identity before uploading media.
    const userId = this.getUserId(req);

    const title = String(dto?.title || '').trim();
    const content = String(dto?.content || '').trim();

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

    // ----------------------------------------
    // IMAGE UPLOAD
    // ----------------------------------------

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
    }

    // ----------------------------------------
    // VIDEO UPLOAD
    // ----------------------------------------

    else {
      if (!videoFile) {
        throw new BadRequestException(
          'Choose an image or video for your story.',
        );
      }

      if (videoFile.size > MAX_VIDEO_SIZE) {
        throw new BadRequestException(
          'Videos must not exceed 100 MB.',
        );
      }

      mediaType = 'video';

      videoUrl = await this.uploadToCloudinary(
        videoFile,
        'video',
      );
    }

    // ----------------------------------------
    // SAVE STORY
    // ----------------------------------------

    return this.storiesService.create(
      {
        ...dto,
        title,
        content,
        imageUrl,
        videoUrl,
        mediaType,
      },
      userId,
    );
  }

  // ==========================================
  // GET ALL STORIES
  // GET /stories
  // Public endpoint with optional JWT identity
  // ==========================================

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  async findAll(
    @Req() req: any,

    @Query('page')
    page = '1',

    @Query('limit')
    limit = '6',

    @Query('session')
    session = '',
  ) {
    const currentUserId = Number(
      req.user?.userId ?? req.user?.id,
    ) || undefined;

    // The frontend should send the same unique
    // session value on every pagination request.
    if (!session || session.length > 120) {
      throw new BadRequestException(
        'A valid story discovery session is required.',
      );
    }

    return this.storiesService.findAll(
      currentUserId,
      Number(page),
      Number(limit),
      session,
    );
  }

  // ==========================================
  // GET MY STORIES
  // GET /stories/mine
  // ==========================================

  @Get('mine')
  @UseGuards(AuthGuard('jwt'))
  async findMine(
    @Req() req: any,

    @Query('page')
    page = '1',

    @Query('limit')
    limit = '12',
  ) {
    const userId = this.getUserId(req);

    return this.storiesService.findMine(
      userId,
      Number(page),
      Number(limit),
    );
  }

  // ==========================================
  // SEARCH STORIES
  // GET /stories/search?q=
  // ==========================================

  @Get('search')
  async search(
    @Query('q')
    q = '',
  ) {
    return this.storiesService.search(q);
  }

  // ==========================================
  // DELETE STORY
  // DELETE /stories/:id
  // ==========================================

  @UseGuards(AuthGuard('jwt'))
  @Delete(':id')
  async deleteStory(
    @Param('id', ParseIntPipe)
    id: number,

    @Req()
    req: any,
  ) {
    const userId = this.getUserId(req);

    return this.storiesService.deleteStory(
      id,
      userId,
    );
  }

  // ==========================================
  // LIKE / UNLIKE STORY
  // POST /stories/:id/like
  // ==========================================

  @UseGuards(AuthGuard('jwt'))
  @Post(':id/like')
  async toggleLike(
    @Param('id', ParseIntPipe)
    id: number,

    @Req()
    req: any,
  ) {
    const userId = this.getUserId(req);

    return this.storiesService.toggleLike(
      id,
      userId,
    );
  }

  // ==========================================
  // ADD COMMENT
  // POST /stories/:id/comments
  // ==========================================

  @UseGuards(AuthGuard('jwt'))
  @Post(':id/comments')
  async addComment(
    @Param('id', ParseIntPipe)
    id: number,

    @Body()
    body: { content: string },

    @Req()
    req: any,
  ) {
    const userId = this.getUserId(req);

    return this.storiesService.addComment(
      id,
      body?.content,
      userId,
    );
  }

  // ==========================================
  // GET COMMENTS
  // GET /stories/:id/comments
  // ==========================================

  @Get(':id/comments')
  async getComments(
    @Param('id', ParseIntPipe)
    id: number,
  ) {
    return this.storiesService.getComments(id);
  }

  // ==========================================
  // GET ONE STORY
  // GET /stories/:id
  // ==========================================

  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  async getOne(
    @Param('id', ParseIntPipe)
    id: number,

    @Req()
    req: any,
  ) {
    const currentUserId = Number(
      req.user?.userId ?? req.user?.id,
    ) || undefined;

    return this.storiesService.findOne(
      id,
      currentUserId,
    );
  }

  // ==========================================
  // UPDATE STORY
  // PATCH /stories/:id
  // ==========================================

  @UseGuards(AuthGuard('jwt'))
  @Patch(':id')
  async update(
    @Param('id', ParseIntPipe)
    id: number,

    @Body()
    dto: Partial<CreateStoryDto>,

    @Req()
    req: any,
  ) {
    const userId = this.getUserId(req);

    return this.storiesService.update(
      id,
      dto,
      userId,
    );
  }
}