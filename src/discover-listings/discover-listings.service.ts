import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DiscoverListing } from './discover-listing.entity';

const CATEGORIES = [
  'jobs',
  'scholarships',
  'funding',
  'business',
  'stores',
  'restaurants',
  'services',
  'products',
  'events',
  'other',
];

@Injectable()
export class DiscoverListingsService {
  constructor(
    @InjectRepository(DiscoverListing)
    private readonly listings: Repository<DiscoverListing>,
  ) {}

  private clean(value: unknown, max: number): string {
    return String(value ?? '').trim().slice(0, max);
  }

  private safeUrl(value: unknown): string | null {
    const raw = this.clean(value, 1000);

    if (!raw) return null;

    try {
      const url = new URL(raw);

      if (!['http:', 'https:'].includes(url.protocol)) {
        return null;
      }

      return url.toString();
    } catch {
      throw new BadRequestException(
        'Please provide a valid http or https link.',
      );
    }
  }

  private publicListing(item: DiscoverListing) {
    return {
      id: item.id,
      title: item.title,
      description: item.description,
      category: item.category,
      location: item.location,
      externalLink: item.externalLink,

      // Account email is never exposed.
      // This is only the explicitly published contact email.
      contactEmail: item.contactEmail,

      videoUrl: item.videoUrl,
      createdAt: item.createdAt,

      creator: {
        id: item.user?.id,
        username: item.user?.username || 'Vindarr member',
        avatar: item.user?.avatar || null,
      },
    };
  }

  async create(userId: number, body: any) {
    const title = this.clean(body?.title, 140);
    const description = this.clean(body?.description, 5000);

    const category = this.clean(
      body?.category || 'business',
      40,
    ).toLowerCase();

    const location =
      this.clean(body?.location, 140) || null;

    const videoUrl = this.safeUrl(body?.videoUrl);

    const contactEmail =
      this.clean(body?.contactEmail, 254).toLowerCase() || null;

    if (!title) {
      throw new BadRequestException(
        'A listing title is required.',
      );
    }

    if (description.length < 10) {
      throw new BadRequestException(
        'Please provide a description of at least 10 characters.',
      );
    }

    if (!CATEGORIES.includes(category)) {
      throw new BadRequestException(
        'Choose a valid listing category.',
      );
    }

    if (!videoUrl) {
      throw new BadRequestException(
        'A video is required for every listing.',
      );
    }

    if (
      contactEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)
    ) {
      throw new BadRequestException(
        'Please provide a valid public contact email.',
      );
    }

    const listing = this.listings.create({
      userId,
      title,
      description,
      category,
      location,
      externalLink: this.safeUrl(body?.externalLink),
      contactEmail,
      videoUrl,
      videoPublicId:
        this.clean(body?.videoPublicId, 255) || null,
      isActive: true,
    });

    const saved = await this.listings.save(listing);

    return this.getOne(saved.id);
  }

  async findAll(params: {
    q?: string;
    category?: string;
    location?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(
      1,
      Number(params.page) || 1,
    );

    const limit = Math.min(
      30,
      Math.max(1, Number(params.limit) || 12),
    );

    const qb = this.listings
      .createQueryBuilder('listing')
      .leftJoinAndSelect('listing.user', 'user')
      .where('listing.isActive = :active', {
        active: true,
      });

    const q = this.clean(params.q, 150);

    const category = this.clean(
      params.category,
      40,
    ).toLowerCase();

    const location = this.clean(
      params.location,
      140,
    );

    if (q) {
      qb.andWhere(
        `(
          LOWER(listing.title) LIKE LOWER(:q)
          OR LOWER(listing.description) LIKE LOWER(:q)
          OR LOWER(listing.category) LIKE LOWER(:q)
        )`,
        {
          q: `%${q}%`,
        },
      );
    }

    if (category && category !== 'all') {
      qb.andWhere(
        'listing.category = :category',
        { category },
      );
    }

    if (location) {
      qb.andWhere(
        'LOWER(listing.location) LIKE LOWER(:location)',
        {
          location: `%${location}%`,
        },
      );
    }

    qb.orderBy('listing.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [rows, total] = await qb.getManyAndCount();

    return {
      results: rows.map((row) =>
        this.publicListing(row),
      ),
      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  }

  async featured(limit = 6) {
    const rows = await this.listings.find({
      where: {
        isActive: true,
      },
      relations: {
        user: true,
      },
      order: {
        createdAt: 'DESC',
      },
      take: Math.min(
        12,
        Math.max(1, limit),
      ),
    });

    return {
      results: rows.map((row) =>
        this.publicListing(row),
      ),
    };
  }

  async getOne(id: number) {
    const item = await this.listings.findOne({
      where: {
        id,
        isActive: true,
      },
      relations: {
        user: true,
      },
    });

    if (!item) {
      throw new NotFoundException(
        'Listing not found.',
      );
    }

    return this.publicListing(item);
  }

  async remove(
    id: number,
    userId: number,
    isAdmin: boolean,
  ) {
    const item = await this.listings.findOne({
      where: { id },
    });

    if (!item) {
      throw new NotFoundException(
        'Listing not found.',
      );
    }

    if (
      item.userId !== userId &&
      !isAdmin
    ) {
      throw new ForbiddenException(
        'You cannot delete this listing.',
      );
    }

    item.isActive = false;

    await this.listings.save(item);

    return {
      success: true,
      message: 'Listing removed.',
    };
  }
}