
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { Job } from './job.entity';
import { User } from '../users/user.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Job,
      User,
    ]),
  ],
  controllers: [
    JobsController,
  ],
  providers: [
    JobsService,
  ],
  exports: [
    JobsService,
  ],
})
export class JobsModule {}
