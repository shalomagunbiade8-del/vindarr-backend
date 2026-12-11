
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

import { Job } from './job.entity';
import { CreateJobDto } from './dto/create-job.dto';
import { User } from '../users/user.entity';

@Injectable()
export class JobsService {
  constructor(
    @InjectRepository(Job)
    private jobRepository: Repository<Job>,

    @InjectRepository(User)
    private userRepository: Repository<User>,
  ) {}

  // =====================================
  // CREATE JOB OR TALENT POST
  // =====================================

  async create(
    dto: CreateJobDto,
    userId: number,
    videoUrl: string,
    cvUrl?: string | null,
    cvOriginalName?: string | null,
  ) {
    const user = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const postType = dto.postType;
    const title = String(dto.title || '').trim();
    const description = String(dto.description || '').trim();
    const email = String(dto.email || '').trim().toLowerCase();

    if (!title) {
      throw new BadRequestException('Title is required.');
    }

    if (!description) {
      throw new BadRequestException('Description is required.');
    }

    if (!videoUrl) {
      throw new BadRequestException('An introduction or job video is required.');
    }

    if (postType === 'talent' && !cvUrl) {
      throw new BadRequestException('A PDF CV is required for talent posts.');
    }

    if (postType === 'job' && cvUrl) {
      throw new BadRequestException('Job listings cannot contain a talent CV.');
    }

    const post = this.jobRepository.create({
      postType,
      title,
      description,
      email,
      videoUrl,

      organization: dto.organization?.trim() || null,
      location: dto.location?.trim() || null,
      salary: dto.salary?.trim() || null,
      employmentType: dto.employmentType?.trim() || null,
      skills: dto.skills?.trim() || null,

      cvUrl: cvUrl || null,
      cvOriginalName: cvOriginalName || null,

      userId,
    });

    const saved = await this.jobRepository.save(post);

    return this.formatPost(saved, user);
  }

  // =====================================
  // FORMAT PUBLIC RESPONSE
  // =====================================

  private formatPost(post: Job, user?: User) {
    return {
      id: post.id,
      postType: post.postType,
      title: post.title,
      description: post.description,
      organization: post.organization,
      location: post.location,
      salary: post.salary,
      employmentType: post.employmentType,
      email: post.email,
      videoUrl: post.videoUrl,
      cvUrl: post.cvUrl,
      cvOriginalName: post.cvOriginalName,
      skills: post.skills,
      userId: post.userId,
      username: user?.username || post.user?.username || 'Vindarr member',
      avatar: user?.avatar || post.user?.avatar || 'https://i.pravatar.cc/150',
      createdAt: post.createdAt,
    };
  }

  // =====================================
  // GET FEED
  // =====================================

  async findAll(
    page = 1,
    limit = 8,
    postType?: string,
  ) {
    page = Math.max(1, Number(page) || 1);

    limit = Math.min(30, Math.max(1, Number(limit) || 8));

    const query = this.jobRepository
      .createQueryBuilder('job')
      .leftJoinAndSelect('job.user', 'user')
      .orderBy('job.createdAt', 'DESC')
      .addOrderBy('job.id', 'DESC');

    if (postType && postType !== 'all') {
      if (!['job', 'talent'].includes(postType)) {
        throw new BadRequestException('Invalid post type.');
      }

      query.andWhere('job.postType = :postType', { postType });
    }

    const [posts, total] = await query
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: posts.map(post => this.formatPost(post)),
      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  }

  // =====================================
  // GET ONE POST
  // =====================================

  async findOne(id: number) {
    const post = await this.jobRepository.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!post) {
      throw new NotFoundException('Job or talent post not found.');
    }

    return this.formatPost(post);
  }

  // =====================================
  // SEARCH
  // =====================================

 
async search(query: string, postType = 'all') {
  const cleanQuery = String(query || '').trim();

  if (!cleanQuery) return [];

  if (!['all', 'job', 'talent'].includes(postType)) {
    throw new BadRequestException('Invalid post type.');
  }

  const conditions: any[] = [
    { title: ILike(`%${cleanQuery}%`) },
    { description: ILike(`%${cleanQuery}%`) },
    { organization: ILike(`%${cleanQuery}%`) },
    { location: ILike(`%${cleanQuery}%`) },
    { skills: ILike(`%${cleanQuery}%`) },
  ];

  const queryBuilder = this.jobRepository
    .createQueryBuilder('job')
    .leftJoinAndSelect('job.user', 'user')
    .where(
      conditions
        .map((_, index) => {
          const fields = [
            'job.title',
            'job.description',
            'job.organization',
            'job.location',
            'job.skills',
          ];

          return `${fields[index]} ILIKE :search`;
        })
        .join(' OR '),
      { search: `%${cleanQuery}%` },
    );

  if (postType !== 'all') {
    queryBuilder.andWhere('job.postType = :postType', {
      postType,
    });
  }

  const posts = await queryBuilder
    .orderBy('job.createdAt', 'DESC')
    .take(30)
    .getMany();

  return posts.map(post => this.formatPost(post));
}


  // =====================================
  // DELETE
  // =====================================

  async deletePost(id: number, userId: number) {
    const post = await this.jobRepository.findOne({
      where: { id },
    });

    if (!post) {
      throw new NotFoundException('Post not found.');
    }

    if (post.userId !== userId) {
      throw new ForbiddenException('You cannot delete this post.');
    }

    await this.jobRepository.delete(id);

    return {
      success: true,
      message: 'Post deleted successfully.',
    };
  }
}
