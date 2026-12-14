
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
  In,
} from 'typeorm';

import { Video } from './video.entity';
import { User } from '../users/user.entity';
import { Understand } from '../understand/understand.entity';
import { Library } from '../library/library.entity';
import { ReviewsService } from '../reviews/reviews.service';


@Injectable()
export class VideosService {

  constructor(

    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    @InjectRepository(Understand)
    private readonly understandRepository: Repository<Understand>,

    @InjectRepository(Library)
    private readonly libraryRepository: Repository<Library>,

    private readonly reviewsService: ReviewsService,

  ) {}


  // ==========================================
  // CREATE CONTENT
  // ==========================================

  async create(
    dto: any,
    userId: number,
  ) {

    const user =
      await this.userRepository.findOne({
        where: {
          id: userId,
        },
      });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const video =
      this.videoRepository.create({

        title: dto.title,

        context: dto.context,

        category: dto.category,

        type: dto.type,

        videoUrl: dto.videoUrl || null,

        fileUrl: dto.fileUrl || null,

        coverUrl: dto.coverUrl || null,

        price: this.normalizePrice(dto.price),

        creator: user,

        creatorId: userId,

      });

    const savedVideo =
      await this.videoRepository.save(video);

    return this.videoRepository.findOne({

      where: {
        id: savedVideo.id,
      },

      relations: [
        'creator',
      ],

    });

  }


  // ==========================================
  // NORMALIZE PRICE
  // ==========================================

  private normalizePrice(
    value: any,
  ): number {

    if (
      value === null ||
      value === undefined ||
      value === ''
    ) {
      return 0;
    }

    const cleaned =
      String(value)
        .replace(/,/g, '')
        .replace(/₦/g, '')
        .trim();

    const number = Number(cleaned);

    if (
      !Number.isFinite(number) ||
      number < 0
    ) {
      return 0;
    }

    return number;

  }


  // ==========================================
  // MAP VIDEO RESPONSE
  // ==========================================

  private mapVideo(
    v: Video,
  ) {

    return {

      id: v.id,

      title: v.title,

      category: v.category,

      context: v.context,

      type: v.type,

      videoUrl: v.videoUrl,

      fileUrl: v.fileUrl,

      coverUrl: v.coverUrl,

      price: v.price,

      understandCount: v.understandCount,

      creatorId: v.creatorId,

      creatorUsername:
        v.creator?.username || 'User',

      creatorAvatar:
        v.creator?.avatar || null,

      comments:
        v.comments || [],

      createdAt: v.createdAt,

    };

  }


  // ==========================================
  // FIND ALL
  //
  // Normal chronological feed.
  // Newest content first.
  //
  // GET /videos?page=1&limit=10
  // ==========================================

  async findAll(
    page: number = 1,
    limit: number = 10,
  ) {

    page = Math.max(
      1,
      Number(page) || 1,
    );

    limit = Math.min(
      50,
      Math.max(
        1,
        Number(limit) || 10,
      ),
    );

    const skip =
      (page - 1) * limit;

    const [
      videos,
      total,
    ] =
      await this.videoRepository.findAndCount({

        relations: [
          'creator',
          'comments',
          'comments.author',
        ],

        order: {
          createdAt: 'DESC',
          id: 'DESC',
        },

        skip,

        take: limit,

      });

    return {

      data: videos.map(
        (video) => this.mapVideo(video),
      ),

      total,

      page,

      limit,

      hasMore:
        skip + videos.length < total,

    };

  }


  // ==========================================
  // SESSION-BASED DISCOVERY FEED
  //
  // GET /videos/feed
  //   ?page=1
  //   &limit=10
  //   &session=UNIQUE_SESSION_KEY
  //
  // TARGET:
  // 30% recent content
  // 70% older content
  //
  // A session key produces one consistent
  // sequence across all pages.
  //
  // A new session key produces a new shuffle.
  //
  // /videos remains chronological.
  // Only /videos/feed uses this algorithm.
  // ==========================================


  // ------------------------------------------
  // CREATE A NUMERIC SEED FROM SESSION KEY
  // ------------------------------------------

  private createSeed(
    value: string,
  ): number {

    let hash = 2166136261;

    for (
      let i = 0;
      i < value.length;
      i++
    ) {

      hash ^= value.charCodeAt(i);

      hash = Math.imul(
        hash,
        16777619,
      );

    }

    return hash >>> 0;

  }


  // ------------------------------------------
  // SEEDED RANDOM GENERATOR
  //
  // Same seed = same random sequence.
  // Different seed = different sequence.
  // ------------------------------------------

  private createRandom(
    seed: number,
  ): () => number {

    let state = seed >>> 0;

    return () => {

      state += 0x6D2B79F5;

      let t = state;

      t = Math.imul(
        t ^ (t >>> 15),
        t | 1,
      );

      t ^= t + Math.imul(
        t ^ (t >>> 7),
        t | 61,
      );

      return (
        (t ^ (t >>> 14)) >>> 0
      ) / 4294967296;

    };

  }


  // ------------------------------------------
  // SEEDED FISHER-YATES SHUFFLE
  // ------------------------------------------

  private shuffleArray<T>(
    items: T[],
    random: () => number,
  ): T[] {

    const result = [...items];

    for (
      let i = result.length - 1;
      i > 0;
      i--
    ) {

      const j = Math.floor(
        random() * (i + 1),
      );

      [
        result[i],
        result[j],
      ] = [
        result[j],
        result[i],
      ];

    }

    return result;

  }


  // ------------------------------------------
  // GET DISCOVERY FEED
  // ------------------------------------------

  async getDiscoveryFeed(
    page: number = 1,
    limit: number = 10,
    session: string = 'vindarr-default',
  ) {

    // ----------------------------------------
    // NORMALIZE PAGINATION
    // ----------------------------------------

    page = Math.max(
      1,
      Number(page) || 1,
    );

    limit = Math.min(
      50,
      Math.max(
        1,
        Number(limit) || 10,
      ),
    );

    const skip =
      (page - 1) * limit;


    // ----------------------------------------
    // NORMALIZE SESSION KEY
    // ----------------------------------------

    const sessionKey =
      String(
        session || 'vindarr-default',
      )
        .trim()
        .slice(0, 200) || 'vindarr-default';


    // ----------------------------------------
    // DEFINE RECENT CONTENT
    //
    // Recent means content published within
    // the last 3 UTC days.
    //
    // The boundary is calculated from UTC
    // midnight to keep the recent/archive
    // partition consistent throughout a day.
    // ----------------------------------------

    const now = new Date();

    const todayStart = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
      ),
    );

    const recentSince = new Date(
      todayStart.getTime() -
      3 * 24 * 60 * 60 * 1000,
    );


    // ----------------------------------------
    // GET RECENT VIDEO IDS
    //
    // Fetch IDs only at this stage.
    // Do not load full video relations for
    // every record in the database.
    // ----------------------------------------

    const recentRows =
      await this.videoRepository

        .createQueryBuilder('video')

        .select(
          'video.id',
          'id',
        )

        .where(
          'video.createdAt >= :recentSince',
          {
            recentSince,
          },
        )

        .orderBy(
          'video.id',
          'ASC',
        )

        .getRawMany<{
          id: number | string;
        }>();


    // ----------------------------------------
    // GET OLDER VIDEO IDS
    // ----------------------------------------

    const olderRows =
      await this.videoRepository

        .createQueryBuilder('video')

        .select(
          'video.id',
          'id',
        )

        .where(
          'video.createdAt < :recentSince',
          {
            recentSince,
          },
        )

        .orderBy(
          'video.id',
          'ASC',
        )

        .getRawMany<{
          id: number | string;
        }>();


    // ----------------------------------------
    // CONVERT IDS TO NUMBERS
    // ----------------------------------------

    const recentIds =
      recentRows.map(
        (row) => Number(row.id),
      );

    const olderIds =
      olderRows.map(
        (row) => Number(row.id),
      );


    // ----------------------------------------
    // TOTAL CONTENT
    // ----------------------------------------

    const recentTotal =
      recentIds.length;

    const olderTotal =
      olderIds.length;

    const total =
      recentTotal + olderTotal;


    // ----------------------------------------
    // EMPTY FEED
    // ----------------------------------------

    if (total === 0) {

      return {

        data: [],

        total: 0,

        page,

        limit,

        hasMore: false,

      };

    }


    // ----------------------------------------
    // CREATE SESSION RANDOM GENERATOR
    // ----------------------------------------

    const seed =
      this.createSeed(sessionKey);

    const random =
      this.createRandom(seed);


    // ----------------------------------------
    // SHUFFLE BOTH POOLS
    //
    // The same session key always produces
    // the same ordering as long as the
    // underlying video IDs and date pools
    // have not changed.
    // ----------------------------------------

    const shuffledRecent =
      this.shuffleArray(
        recentIds,
        random,
      );

    const shuffledOlder =
      this.shuffleArray(
        olderIds,
        random,
      );


    // ----------------------------------------
    // CALCULATE 30/70 MIX
    //
    // We calculate the target across the
    // complete available feed, not separately
    // on every page.
    //
    // If one pool is too small, the other
    // pool fills the remaining positions.
    // ----------------------------------------

    let recentSlotsCount =
      Math.round(total * 0.3);

    recentSlotsCount =
      Math.min(
        recentTotal,
        recentSlotsCount,
      );

    // If there are not enough older videos,
    // increase the recent allocation.

    if (
      total - recentSlotsCount >
      olderTotal
    ) {

      recentSlotsCount =
        total - olderTotal;

    }


    // ----------------------------------------
    // CREATE SLOT PATTERN
    //
    // true  = recent video
    // false = older video
    //
    // Shuffle the slots too, so the position
    // of recent videos changes per session.
    // ----------------------------------------

    const slots: boolean[] = [];

    for (
      let i = 0;
      i < recentSlotsCount;
      i++
    ) {

      slots.push(true);

    }

    const olderSlotsCount =
      total - recentSlotsCount;

    for (
      let i = 0;
      i < olderSlotsCount;
      i++
    ) {

      slots.push(false);

    }

    const shuffledSlots =
      this.shuffleArray(
        slots,
        random,
      );


    // ----------------------------------------
    // BUILD THE COMPLETE SESSION SEQUENCE
    // ----------------------------------------

    const orderedIds: number[] = [];

    let recentIndex = 0;

    let olderIndex = 0;

    for (
      const useRecent of shuffledSlots
    ) {

      if (
        useRecent &&
        recentIndex < shuffledRecent.length
      ) {

        orderedIds.push(
          shuffledRecent[recentIndex],
        );

        recentIndex++;

        continue;

      }

      if (
        !useRecent &&
        olderIndex < shuffledOlder.length
      ) {

        orderedIds.push(
          shuffledOlder[olderIndex],
        );

        olderIndex++;

        continue;

      }

      // Fallback in case one pool runs out.

      if (
        olderIndex < shuffledOlder.length
      ) {

        orderedIds.push(
          shuffledOlder[olderIndex],
        );

        olderIndex++;

        continue;

      }

      if (
        recentIndex < shuffledRecent.length
      ) {

        orderedIds.push(
          shuffledRecent[recentIndex],
        );

        recentIndex++;

      }

    }


    // ----------------------------------------
    // GET THE REQUESTED PAGE IDS
    // ----------------------------------------

    const pageIds =
      orderedIds.slice(
        skip,
        skip + limit,
      );


    // ----------------------------------------
    // NO CONTENT ON THIS PAGE
    // ----------------------------------------

    if (pageIds.length === 0) {

      return {

        data: [],

        total,

        page,

        limit,

        hasMore: false,

      };

    }


    // ----------------------------------------
    // FETCH FULL VIDEO RECORDS
    //
    // Only load the records needed for this
    // page, including creator and comments.
    // ----------------------------------------

    const videos =
      await this.videoRepository.find({

        where: {
          id: In(pageIds),
        },

        relations: [
          'creator',
          'comments',
          'comments.author',
        ],

      });


    // ----------------------------------------
    // RESTORE SESSION ORDER
    //
    // SQL IN() does not guarantee the order
    // of returned records.
    //
    // Restore the exact shuffled order here.
    // ----------------------------------------

    const videoMap =
      new Map<number, Video>();

    for (
      const video of videos
    ) {

      videoMap.set(
        Number(video.id),
        video,
      );

    }

    const orderedVideos =
      pageIds

        .map(
          (id) => videoMap.get(id),
        )

        .filter(
          (video): video is Video =>
            Boolean(video),
        );


    // ----------------------------------------
    // HAS MORE
    // ----------------------------------------

    const hasMore =
      skip + pageIds.length < total;


    // ----------------------------------------
    // RESPONSE
    // ----------------------------------------

    return {

      data: orderedVideos.map(
        (video) => this.mapVideo(video),
      ),

      total,

      page,

      limit,

      hasMore,

    };

  }


  // ==========================================
  // FIND ONE
  // ==========================================

  async findOne(
    id: number,
  ) {

    const video =
      await this.videoRepository.findOne({

        where: {
          id,
        },

        relations: [
          'creator',
          'comments',
          'comments.author',
        ],

      });

    if (!video) {

      throw new NotFoundException(
        'Content not found',
      );

    }

    const rating =
      await this.reviewsService.getProductRating(
        video.id,
      );

    return {

      id: video.id,

      title: video.title,

      category: video.category,

      context: video.context,

      type: video.type,

      videoUrl: video.videoUrl,

      fileUrl: video.fileUrl,

      coverUrl: video.coverUrl,

      price: video.price,

      creatorId: video.creatorId,

      creatorUsername:
        video.creator?.username || 'User',

      creatorAvatar:
        video.creator?.avatar || null,

      creatorEmail:
        video.creator?.email || null,

      comments:
        video.comments || [],

      averageRating:
        rating.averageRating,

      totalReviews:
        rating.totalReviews,

      createdAt: video.createdAt,

    };

  }


  // ==========================================
  // RELATED VIDEOS
  // ==========================================

  async getRelatedVideos(
    id: number,
  ) {

    const currentVideo =
      await this.videoRepository.findOne({

        where: {
          id,
        },

      });

    if (!currentVideo) {

      throw new NotFoundException(
        'Video not found',
      );

    }

    const related =
      await this.videoRepository

        .createQueryBuilder('video')

        .leftJoinAndSelect(
          'video.creator',
          'creator',
        )

        .where(
          'video.category = :category',
          {
            category: currentVideo.category,
          },
        )

        .andWhere(
          'video.id != :id',
          {
            id,
          },
        )

        .orderBy(
          'video.understandCount',
          'DESC',
        )

        .addOrderBy(
          'video.createdAt',
          'DESC',
        )

        .take(10)

        .getMany();

    return related.map(
      (video) => ({

        id: video.id,

        title: video.title,

        category: video.category,

        context: video.context,

        type: video.type,

        videoUrl: video.videoUrl,

        fileUrl: video.fileUrl,

        coverUrl: video.coverUrl,

        price: video.price,

        understandCount:
          video.understandCount,

        creatorId: video.creatorId,

        creatorUsername:
          video.creator?.username || 'User',

        creatorAvatar:
          video.creator?.avatar || null,

        createdAt: video.createdAt,

      }),
    );

  }


  // ==========================================
  // CREATOR CONTENT
  // ==========================================

  async getVideosByCreator(
    creatorId: number,
  ) {

    return this.videoRepository.find({

      where: {
        creatorId,
      },

      relations: [
        'creator',
      ],

      order: {
        createdAt: 'DESC',
      },

    });

  }


  // ==========================================
  // DELETE
  // ==========================================

  async deleteVideo(
    id: number,
    userId: number,
  ) {

    const video =
      await this.videoRepository.findOne({

        where: {
          id,
        },

      });

    if (!video) {

      throw new NotFoundException(
        'Video not found',
      );

    }

    if (
      Number(video.creatorId) !==
      Number(userId)
    ) {

      throw new ForbiddenException(
        'You cannot delete this video',
      );

    }

    await this.videoRepository.delete(id);

    return {

      message:
        'Video deleted successfully',

    };

  }


  // ==========================================
  // UNDERSTAND
  // ==========================================

  async pressUnderstand(
    videoId: number,
    userId: number,
  ) {

    const video =
      await this.videoRepository.findOne({

        where: {
          id: videoId,
        },

      });

    if (!video) {

      throw new NotFoundException(
        'Video not found',
      );

    }

    const existing =
      await this.understandRepository.findOne({

        where: {
          videoId,
          userId,
        },

      });

    if (existing) {

      return {

        understandCount:
          video.understandCount,

        message:
          'Already understood',

      };

    }

    const understand =
      this.understandRepository.create({

        videoId,

        userId,

      });

    await this.understandRepository.save(
      understand,
    );

    video.understandCount =
      (video.understandCount || 0) + 1;

    await this.videoRepository.save(video);

    const creator =
      await this.userRepository.findOne({

        where: {
          id: video.creatorId,
        },

      });

    if (creator) {

      creator.totalUnderstand =
        (creator.totalUnderstand || 0) + 1;

      await this.userRepository.save(
        creator,
      );

    }

    return {

      understandCount:
        video.understandCount,

    };

  }


  // ==========================================
  // SEARCH
  // ==========================================

  async searchVideos(
    query: string,
  ) {

    if (!query || !query.trim()) {
      return [];
    }

    const searchTerm =
      `%${query.trim()}%`;

    const videos =
      await this.videoRepository

        .createQueryBuilder('video')

        .leftJoinAndSelect(
          'video.creator',
          'creator',
        )

        .leftJoinAndSelect(
          'video.comments',
          'comments',
        )

        .leftJoinAndSelect(
          'comments.author',
          'commentAuthor',
        )

        .where(
          'LOWER(video.title) LIKE LOWER(:query)',
          {
            query: searchTerm,
          },
        )

        .orWhere(
          'LOWER(video.category) LIKE LOWER(:query)',
          {
            query: searchTerm,
          },
        )

        .orWhere(
          'LOWER(video.context) LIKE LOWER(:query)',
          {
            query: searchTerm,
          },
        )

        .orderBy(
          'video.createdAt',
          'DESC',
        )

        .getMany();

    return videos.map(
      (video) => this.mapVideo(video),
    );

  }


  // ==========================================
  // MARKET
  // ==========================================

  async getMarket(
    type?: string,
  ) {

    const query =
      this.videoRepository

        .createQueryBuilder('item')

        .leftJoinAndSelect(
          'item.creator',
          'creator',
        )

        .leftJoinAndSelect(
          'item.comments',
          'comments',
        )

        .orderBy(
          'item.createdAt',
          'DESC',
        );

    if (
      type &&
      type !== 'all'
    ) {

      query.andWhere(
        'item.type = :type',
        {
          type,
        },
      );

    }

    const items =
      await query.getMany();

    return {

      data: items.map(
        (item) => ({

          id: item.id,

          title: item.title,

          context: item.context,

          type: item.type,

          videoUrl: item.videoUrl,

          fileUrl: item.fileUrl,

          coverUrl: item.coverUrl,

          price: item.price,

          creatorId: item.creatorId,

          creatorUsername:
            item.creator?.username || 'User',

          creatorEmail:
            item.creator?.email || null,

          creatorAvatar:
            item.creator?.avatar || null,

          comments:
            item.comments || [],

          createdAt: item.createdAt,

        }),
      ),

    };

  }


  // ==========================================
  // UPDATE CONTENT
  //
  // Cloudinary media has already been
  // uploaded by the browser.
  // ==========================================

  async updateVideo(
    id: number,
    dto: any,
    userId: number,
  ) {

    const video =
      await this.videoRepository.findOne({

        where: {
          id,
        },

      });

    if (!video) {

      throw new NotFoundException(
        'Content not found',
      );

    }

    if (
      Number(video.creatorId) !==
      Number(userId)
    ) {

      throw new ForbiddenException(
        'You cannot edit this content',
      );

    }

    const allowedFields = [

      'title',
      'context',
      'category',
      'type',
      'videoUrl',
      'fileUrl',
      'coverUrl',
      'price',

    ];

    const hasUpdate =
      allowedFields.some(
        (field) =>
          dto &&
          dto[field] !== undefined,
      );

    if (!hasUpdate) {

      throw new BadRequestException(
        'No valid fields were provided for update',
      );

    }

    if (dto.title !== undefined) {

      video.title =
        String(dto.title).trim();

    }

    if (dto.context !== undefined) {

      video.context =
        String(dto.context).trim();

    }

    if (dto.category !== undefined) {

      video.category =
        dto.category;

    }

    if (dto.type !== undefined) {

      video.type =
        dto.type;

    }

    if (dto.videoUrl !== undefined) {

      video.videoUrl =
        dto.videoUrl || null;

    }

    if (dto.fileUrl !== undefined) {

      video.fileUrl =
        dto.fileUrl || null;

    }

    if (dto.coverUrl !== undefined) {

      video.coverUrl =
        dto.coverUrl || null;

    }

    if (dto.price !== undefined) {

      video.price =
        this.normalizePrice(dto.price);

    }

    return this.videoRepository.save(video);

  }

}
