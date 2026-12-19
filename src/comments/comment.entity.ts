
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

  @Column({ type: 'text' })
  text: string;

  @Column({ type: 'int', default: 0 })
  time: number;

  // A reply points to the comment it directly replies to.
  // This supports multiple levels of nested replies.
  @Column({ type: 'int', nullable: true })
  parentId?: number | null;

  // Soft deletion preserves the conversation when a comment
  // has replies belonging to other users.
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

}