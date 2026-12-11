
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

  // Company name for jobs; optional organization for talent.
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
    type: 'text',
  })
  videoUrl: string;

  // Talent CV. Null for job listings.
  @Column({
    type: 'text',
    nullable: true,
  })
  cvUrl: string | null;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  cvOriginalName: string | null;

  // Optional comma-separated skills.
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
