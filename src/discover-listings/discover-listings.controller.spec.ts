import { Test, TestingModule } from '@nestjs/testing';
import { DiscoverListingsController } from './discover-listings.controller';

describe('DiscoverListingsController', () => {
  let controller: DiscoverListingsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DiscoverListingsController],
    }).compile();

    controller = module.get<DiscoverListingsController>(DiscoverListingsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
