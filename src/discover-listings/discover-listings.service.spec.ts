import { Test, TestingModule } from '@nestjs/testing';
import { DiscoverListingsService } from './discover-listings.service';

describe('DiscoverListingsService', () => {
  let service: DiscoverListingsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [DiscoverListingsService],
    }).compile();

    service = module.get<DiscoverListingsService>(DiscoverListingsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
