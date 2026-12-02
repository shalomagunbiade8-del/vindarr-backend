import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../users/user.entity';

@Entity('discover_listings')
@Index(['category', 'createdAt'])
@Index(['location'])
export class DiscoverListing {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  userId: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE', eager: false })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'varchar', length: 140 })
  title: string;

  @Column({ type: 'text' })
  description: string;

  @Column({ type: 'varchar', length: 40, default: 'business' })
  category: string;

  @Column({ type: 'varchar', length: 140, nullable: true })
  location: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  externalLink: string | null;

  // Only returned publicly when the poster explicitly chooses to publish it.
  @Column({ type: 'varchar', length: 254, nullable: true })
  contactEmail: string | null;

  @Column({ type: 'varchar', length: 2048 })
  videoUrl: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  videoPublicId: string | null;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}