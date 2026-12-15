
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  UseGuards,
  Req,
  UseInterceptors,
  UploadedFiles,
  Query,
  BadRequestException,
  ParseIntPipe,
  Body,
} from '@nestjs/common';

import { AuthGuard } from '@nestjs/passport';

import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

import { v2 as cloudinary } from 'cloudinary';
import * as streamifier from 'streamifier';

import { JobsService } from './jobs.service';
import { CreateJobDto } from './dto/create-job.dto';

const MAX_VIDEO_SIZE = 100 * 1024 * 1024;
const MAX_CV_SIZE = 10 * 1024 * 1024;

interface UploadedJobFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

interface JobUploadFields {
  video?: UploadedJobFile[];
  cv?: UploadedJobFile[];
}

@Controller('jobs')
export class JobsController {
  constructor(
    private readonly jobsService: JobsService,
  ) {}

  // =====================================================
  // AUTHENTICATED USER ID
  // =====================================================

  private getUserId(req: any): number {
    const userId = Number(
      req.user?.userId ?? req.user?.id,
    );

    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Your login session could not be verified.',
      );
    }

    return userId;
  }

  // =====================================================
  // CLOUDINARY UPLOAD
  // =====================================================

  private async uploadToCloudinary(
    file: UploadedJobFile,
    resourceType: 'video' | 'raw',
    folder: string,
  ): Promise<string> {
    const originalName = file.originalname
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 120);

    const publicId = resourceType === 'raw'
      ? `${Date.now()}_${originalName.replace(/\.pdf$/i, '')}`
      : undefined;

    const result: any = await new Promise(
      (resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            resource_type: resourceType,
            folder,
            ...(publicId ? { public_id: publicId } : {}),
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
      throw new BadRequestException('File upload failed.');
    }

    return result.secure_url;
  }

  // =====================================================
  // CREATE JOB OR TALENT POST
  // =====================================================

  @Post()
  @UseGuards(AuthGuard('jwt'))
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'video', maxCount: 1 },
        { name: 'cv', maxCount: 1 },
      ],
      {
        storage: memoryStorage(),
        limits: {
          fileSize: MAX_VIDEO_SIZE,
          files: 2,
        },
        fileFilter: (_req, file, callback) => {
          const isVideo = file.mimetype?.startsWith('video/');
          const isPdf =
            file.mimetype === 'application/pdf' ||
            file.originalname?.toLowerCase().endsWith('.pdf');

          if (file.fieldname === 'video' && !isVideo) {
            return callback(
              new BadRequestException(
                'Only video files are accepted in the video field.',
              ),
              false,
            );
          }

          if (file.fieldname === 'cv' && !isPdf) {
            return callback(
              new BadRequestException('CV must be a PDF document.'),
              false,
            );
          }

          if (!['video', 'cv'].includes(file.fieldname)) {
            return callback(
              new BadRequestException('Unexpected upload field.'),
              false,
            );
          }

          callback(null, true);
        },
      },
    ),
  )
  async create(
    @UploadedFiles() files: JobUploadFields,
    @Body() dto: CreateJobDto,
    @Req() req: any,
  ) {
    const videoFile = files?.video?.[0];
    const cvFile = files?.cv?.[0];

    if (!videoFile) {
      throw new BadRequestException('Please upload a video.');
    }

    if (videoFile.size > MAX_VIDEO_SIZE) {
      throw new BadRequestException('Video must not exceed 100 MB.');
    }

    if (cvFile && cvFile.size > MAX_CV_SIZE) {
      throw new BadRequestException('CV must not exceed 10 MB.');
    }

    if (dto.postType === 'talent' && !cvFile) {
      throw new BadRequestException(
        'Please attach your CV in PDF format.',
      );
    }

    if (dto.postType === 'job' && cvFile) {
      throw new BadRequestException(
        'A CV should only be attached to a talent post.',
      );
    }

    const userId = this.getUserId(req);

    const videoUrl = await this.uploadToCloudinary(
      videoFile,
      'video',
      'vindarr_jobs/videos',
    );

    let cvUrl: string | null = null;

    if (cvFile) {
      cvUrl = await this.uploadToCloudinary(
        cvFile,
        'raw',
        'vindarr_jobs/cvs',
      );
    }

    return this.jobsService.create(
      dto,
      userId,
      videoUrl,
      cvUrl,
      cvFile?.originalname || null,
    );
  }

  // =====================================================
  // MY POSTS
  // GET /jobs/mine
  // =====================================================

  @Get('mine')
  @UseGuards(AuthGuard('jwt'))
  findMine(@Req() req: any) {
    return this.jobsService.findMine(
      this.getUserId(req),
    );
  }

  // =====================================================
  // SEARCH
  // GET /jobs/search?q=...&type=...
  // =====================================================

  @Get('search')
  search(
    @Query('q') q = '',
    @Query('type') type = 'all',
  ) {
    return this.jobsService.search(q, type);
  }

  // =====================================================
  // SESSION-BASED FEED
  // GET /jobs?page=1&limit=8&type=all&session=...
  // =====================================================

  @Get()
  findAll(
    @Query('page') page = '1',
    @Query('limit') limit = '8',
    @Query('type') type = 'all',
    @Query('session') session = '',
  ) {
    return this.jobsService.findAll(
      Number(page),
      Number(limit),
      type,
      session,
    );
  }

  // =====================================================
  // EDIT POST
  // PATCH /jobs/:id
  // =====================================================

  @Patch(':id')
  @UseGuards(AuthGuard('jwt'))
  updatePost(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: Partial<CreateJobDto>,
    @Req() req: any,
  ) {
    return this.jobsService.updatePost(
      id,
      this.getUserId(req),
      dto,
    );
  }

  // =====================================================
  // DELETE POST
  // DELETE /jobs/:id
  // =====================================================

  @Delete(':id')
  @UseGuards(AuthGuard('jwt'))
  deletePost(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    return this.jobsService.deletePost(
      id,
      this.getUserId(req),
    );
  }

  // =====================================================
  // GET ONE POST
  // GET /jobs/:id
  // =====================================================

  @Get(':id')
  findOne(
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.jobsService.findOne(id);
  }
}
