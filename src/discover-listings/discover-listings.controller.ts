
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';

import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { memoryStorage } from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import * as streamifier from 'streamifier';

import { DiscoverListingsService } from './discover-listings.service';

const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

// Local upload type avoids dependency on Express.Multer namespace.
interface UploadedVideoFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

function getUser(
  req: Request,
): { id: number; role?: string } {
  const user: any = (req as any).user;

  const id = Number(user?.id ?? user?.userId);

  if (!Number.isInteger(id) || id <= 0) {
    throw new BadRequestException(
      'Your login session could not be verified.',
    );
  }

  return {
    id,
    role: user?.role,
  };
}

@Controller('listings')
export class DiscoverListingsController {
  constructor(
    private readonly service: DiscoverListingsService,
  ) {}

  // GET /listings
  @Get()
  list(
    @Query('q') q = '',
    @Query('category') category = 'all',
    @Query('location') location = '',
    @Query('page') page = '1',
    @Query('limit') limit = '12',
  ) {
    return this.service.findAll({
      q,
      category,
      location,
      page: Number(page),
      limit: Number(limit),
    });
  }

  // GET /listings/featured
  @Get('featured')
  featured(
    @Query('limit') limit = '6',
  ) {
    return this.service.featured(Number(limit));
  }

  // GET /listings/:id
  @Get(':id')
  getOne(
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.getOne(id);
  }

  // POST /listings/upload-video
  // Authenticated video-only upload.
  @Post('upload-video')
  @UseGuards(AuthGuard('jwt'))
  @UseInterceptors(
    FileInterceptor('video', {
      storage: memoryStorage(),
      limits: {
        fileSize: MAX_VIDEO_BYTES,
      },
      fileFilter: (_req, file, callback) => {
        if (
          !file.mimetype ||
          !file.mimetype.startsWith('video/')
        ) {
          return callback(
            new BadRequestException(
              'Only video files are allowed.',
            ),
            false,
          );
        }

        callback(null, true);
      },
    }),
  )
  async uploadVideo(
    @UploadedFile() file: UploadedVideoFile,
  ) {
    if (!file) {
      throw new BadRequestException(
        'Choose a video to upload.',
      );
    }

    if (!file.mimetype.startsWith('video/')) {
      throw new BadRequestException(
        'Only video files are allowed.',
      );
    }

    const uploaded: any = await new Promise(
      (resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            resource_type: 'video',
            folder: 'vindarr_discover_listings',
            chunk_size: 6_000_000,
          },
          (error, result) => {
            if (error) {
              return reject(error);
            }

            resolve(result);
          },
        );

        streamifier
          .createReadStream(file.buffer)
          .pipe(stream);
      },
    );

    if (!uploaded?.secure_url) {
      throw new BadRequestException(
        'The video upload could not be completed.',
      );
    }

    return {
      videoUrl: uploaded.secure_url,
      publicId: uploaded.public_id,
      duration: uploaded.duration ?? null,
      format: uploaded.format ?? null,
    };
  }

  // POST /listings
  @Post()
  @UseGuards(AuthGuard('jwt'))
  create(
    @Req() req: Request,
    @Body() body: any,
  ) {
    const user = getUser(req);

    return this.service.create(user.id, body);
  }

  // DELETE /listings/:id
  @Delete(':id')
  @UseGuards(AuthGuard('jwt'))
  remove(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const user = getUser(req);

    return this.service.remove(
      id,
      user.id,
      user.role === 'admin',
    );
  }
}