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
  StreamableFile,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';

import { AuthGuard } from '@nestjs/passport';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

import { v2 as cloudinary } from 'cloudinary';
import * as streamifier from 'streamifier';
import { Readable } from 'stream';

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
  // CLOUDINARY VIDEO UPLOAD
  // =====================================================

  private async uploadVideoToCloudinary(
    file: UploadedJobFile,
  ): Promise<string> {
    const result: any = await new Promise(
      (resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            resource_type: 'video',
            folder: 'vindarr_jobs/videos',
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
      throw new InternalServerErrorException(
        'The video upload could not be completed.',
      );
    }

    return result.secure_url;
  }

  // =====================================================
  // AUTHENTICATED CLOUDINARY CV UPLOAD
  // =====================================================

  private async uploadCvToCloudinary(
    file: UploadedJobFile,
  ): Promise<string> {
    const originalName = file.originalname
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 100);

    const publicId =
      `cv_${Date.now()}_${Math.random().toString(36).slice(2, 12)}_${originalName.replace(/\.pdf$/i, '')}`;

    const result: any = await new Promise(
      (resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            resource_type: 'raw',
            type: 'authenticated',
            access_mode: 'authenticated',
            folder: 'vindarr_jobs/cvs',
            public_id: publicId,
            format: 'pdf',
            overwrite: false,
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

    if (!result?.public_id) {
      throw new InternalServerErrorException(
        'The CV upload could not be completed.',
      );
    }

    return result.public_id;
  }

  // =====================================================
  // CREATE JOB OR TALENT POST
  // POST /jobs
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
          if (file.fieldname === 'video') {
            if (!file.mimetype?.startsWith('video/')) {
              return callback(
                new BadRequestException(
                  'Only video files are accepted in the video field.',
                ),
                false,
              );
            }

            return callback(null, true);
          }

          if (file.fieldname === 'cv') {
            const isPdf =
              file.mimetype === 'application/pdf' ||
              file.originalname?.toLowerCase().endsWith('.pdf');

            if (!isPdf) {
              return callback(
                new BadRequestException(
                  'CV must be a PDF document.',
                ),
                false,
              );
            }

            return callback(null, true);
          }

          return callback(
            new BadRequestException('Unexpected upload field.'),
            false,
          );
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
      throw new BadRequestException(
        'Video must not exceed 100 MB.',
      );
    }

    if (cvFile && cvFile.size > MAX_CV_SIZE) {
      throw new BadRequestException(
        'CV must not exceed 10 MB.',
      );
    }

    if (cvFile) {
      const pdfSignature = cvFile.buffer
        .subarray(0, 5)
        .toString('ascii');

      if (pdfSignature !== '%PDF-') {
        throw new BadRequestException(
          'The uploaded CV is not a valid PDF file.',
        );
      }
    }

    const postType = String(dto.postType || '')
      .trim()
      .toLowerCase();

    if (!['job', 'talent'].includes(postType)) {
      throw new BadRequestException('Invalid post type.');
    }

    if (postType === 'talent' && !cvFile) {
      throw new BadRequestException(
        'Please attach your CV in PDF format.',
      );
    }

    if (postType === 'job' && cvFile) {
      throw new BadRequestException(
        'A CV should only be attached to a talent post.',
      );
    }

    const userId = this.getUserId(req);

    const videoUrl = await this.uploadVideoToCloudinary(
      videoFile,
    );

    let cvPublicId: string | null = null;

    if (cvFile) {
      cvPublicId = await this.uploadCvToCloudinary(cvFile);
    }

    return this.jobsService.create(
      dto,
      userId,
      videoUrl,
      cvPublicId,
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
  // PROTECTED CV VIEWER
  // GET /jobs/:id/cv
  //
  // The PDF is streamed through the authenticated API.
  // The Cloudinary URL is never sent to the frontend.
  // =====================================================

  @Get(':id/cv')
  @UseGuards(AuthGuard('jwt'))
  async viewCv(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StreamableFile> {
    const cv = await this.jobsService.getCvForViewer(id);

    const expiresAt = Math.floor(Date.now() / 1000) + 60;

    let privateUrl: string;

    try {
      privateUrl = cloudinary.utils.private_download_url(
        cv.publicId,
        'pdf',
        {
          resource_type: 'raw',
          type: 'authenticated',
          expires_at: expiresAt,
        },
      );
    } catch {
      throw new InternalServerErrorException(
        'Unable to create a secure CV viewing link.',
      );
    }

    let response: Response;

    try {
      response = await fetch(privateUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new NotFoundException(
        'The CV file could not be retrieved.',
      );
    }

    if (!response.ok || !response.body) {
      throw new NotFoundException(
        'The CV file is unavailable.',
      );
    }

    const contentType = response.headers.get('content-type') || '';

    if (
      !contentType.toLowerCase().includes('application/pdf')
    ) {
      throw new BadRequestException(
        'The stored CV is not a PDF document.',
      );
    }

    const safeName = String(cv.originalName || 'vindarr-cv.pdf')
      .replace(/[\r\n"]/g, '')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 150);

    const stream = Readable.fromWeb(
      response.body as any,
    );

    return new StreamableFile(stream, {
      type: 'application/pdf',
      disposition: `inline; filename="${safeName}"`,
      length: Number(response.headers.get('content-length')) || undefined,
    });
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