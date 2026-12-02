import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { DiscoverListing } from './discover-listing.entity';
import { DiscoverListingsController } from './discover-listings.controller';
import { DiscoverListingsService } from './discover-listings.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      DiscoverListing,
    ]),
  ],

  controllers: [
    DiscoverListingsController,
  ],

  providers: [
    DiscoverListingsService,
  ],

  exports: [
    DiscoverListingsService,
  ],
})
export class DiscoverListingsModule {}