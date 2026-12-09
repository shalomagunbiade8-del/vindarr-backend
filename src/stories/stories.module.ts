
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Story } from './story.entity';
import { StoryComment } from './story-comment.entity';

import { StoriesService } from './stories.service';
import { StoriesController } from './stories.controller';

import { User } from '../users/user.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Story,
      StoryComment,
      User,
    ]),
  ],

  controllers: [
    StoriesController,
  ],

  providers: [
    StoriesService,
  ],

  exports: [
    StoriesService,
  ],
})
export class StoriesModule {}
