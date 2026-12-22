import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';

import { User } from '../users/user.entity';

export type JobPostType = 'job' | 'talent';

@Entity('jobs')
@Index(['postType', 'createdAt'])
export class Job {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({
    type: 'varchar',
    length: 10,
  })
  postType: JobPostType;

  @Column({
    type: 'varchar',
    length: 180,
  })
  title: string;

  @Column({
    type: 'text',
  })
  description: string;

  @Column({
    type: 'varchar',
    length: 180,
    nullable: true,
  })
  organization: string | null;

  @Column({
    type: 'varchar',
    length: 180,
    nullable: true,
  })
  location: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  salary: string | null;

  @Column({
    type: 'varchar',
    length: 80,
    nullable: true,
  })
  employmentType: string | null;

  @Column({
    type: 'text',
  })
  email: string;

  @Column({
    type: 'varchar',
    length: 2048,
    nullable: true,
  })
  website: string | null;

  @Column({
    type: 'text',
  })
  videoUrl: string;

  /**
   * Legacy field.
   * Older CVs may still have a public Cloudinary URL here.
   * New uploads must use cvPublicId instead.
   */
  @Column({
    type: 'text',
    nullable: true,
  })
  cvUrl: string | null;

  /**
   * Cloudinary public ID for authenticated raw PDF delivery.
   * This is not a public URL.
   */
  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  cvPublicId: string | null;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  cvOriginalName: string | null;

  @Column({
    type: 'text',
    nullable: true,
  })
  skills: string | null;

  @Column()
  userId: number;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'userId' })
  user: User;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}