
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
} from 'typeorm';

import { User } from '../users/user.entity';
import { Video } from '../videos/video.entity';
import { Story } from '../stories/story.entity';

@Entity()
export class Comment {
  @PrimaryGeneratedColumn()
  id: number;

  // Nullable to remain compatible with existing database records.
  @Column({
    type: 'text',
    nullable: true,
  })
  text: string | null;

  @Column({ type: 'int', default: 0 })
  time: number;

  // A reply points to the comment it directly replies to.
  // Supports nested comment threads.
  @Column({ type: 'int', nullable: true })
  parentId?: number | null;

  // Soft deletion preserves replies when a comment is deleted.
  @Column({ type: 'boolean', default: false })
  isDeleted: boolean;

  @ManyToOne(
    () => User,
    user => user.comments,
    {
      nullable: false,
    },
  )
  author: User;

  @ManyToOne(
    () => Video,
    video => video.comments,
    {
      nullable: true,
      onDelete: 'CASCADE',
    },
  )
  video?: Video;

  @ManyToOne(
    () => Story,
    {
      nullable: true,
      onDelete: 'CASCADE',
    },
  )
  story?: Story;

  @CreateDateColumn()
  createdAt: Date;
}
