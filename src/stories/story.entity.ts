import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  OneToMany,
} from 'typeorm';

import { User } from '../users/user.entity';
import { StoryComment } from './story-comment.entity';

@Entity()
export class Story {
  @PrimaryGeneratedColumn()
  id: number;

  // =====================================
  // STORY CONTENT
  // =====================================

  @Column({
    nullable: true,
  })
  title: string;

  @Column({
    type: 'text',
    nullable: true,
  })
  content: string;

  // =====================================
  // STORY MEDIA
  // =====================================

  @Column({
    type: 'text',
    nullable: true,
  })
  imageUrl: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  videoUrl: string | null;

  @Column({
    type: 'varchar',
    length: 10,
    default: 'image',
  })
  mediaType: 'image' | 'video';

  // =====================================
  // AUTHOR INFORMATION
  // =====================================

  @Column({
    nullable: true,
  })
  avatar: string;

  @Column()
  userId: number;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'userId' })
  user: User;

  // =====================================
  // COMMENTS
  // =====================================

  @OneToMany(
    () => StoryComment,
    comment => comment.story,
  )
  comments: StoryComment[];

  // =====================================
  // LIKES
  // =====================================

  @Column('int', {
    array: true,
    default: [],
  })
  likedBy: number[];

  // =====================================
  // DATE
  // =====================================

  @CreateDateColumn()
  createdAt: Date;
}