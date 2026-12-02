
import {
  BadRequestException,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Query,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import {
  DiscoverService,
  DiscoverResult,
} from './discover.service';

@Controller('discover')
export class DiscoverController {
  constructor(private readonly discoverService: DiscoverService) {}

  @Get('search')
async search(
  @Query('q') query: string,
  @Query('category') category = 'all',
  @Query('location') location = '',
  @Query('page') page = '1',
  @Query('limit') limit = '10',
  @Req() request: Request,
): Promise<{
  results: DiscoverResult[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  query: string;
  category: string;
  location: string;
  source: string;
  live: boolean;
  searchedAt: string;
}> {
    const cleanQuery = String(query || '').trim();

    if (cleanQuery.length < 2) {
      throw new BadRequestException(
        'Search query must contain at least 2 characters.',
      );
    }

    if (cleanQuery.length > 150) {
      throw new BadRequestException(
        'Search query cannot exceed 150 characters.',
      );
    }

    const pageNumber = Number(page);
    const limitNumber = Number(limit);

    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      throw new BadRequestException('Invalid page number.');
    }

    if (
      !Number.isInteger(limitNumber) ||
      limitNumber < 1 ||
      limitNumber > 10
    ) {
      throw new BadRequestException('Limit must be between 1 and 10.');
    }

    const ip =
      request.ip ||
      request.socket?.remoteAddress ||
      'unknown';

    try {
      this.discoverService.checkRateLimit(ip);
    } catch (error) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many Discover searches. Please try again shortly.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.discoverService.search({
      query: cleanQuery,
      category,
      location: String(location || '').trim().slice(0, 100),
      page: pageNumber,
      limit: limitNumber,
    });
  }
}
