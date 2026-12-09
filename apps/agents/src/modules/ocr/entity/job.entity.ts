import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { ModelUsage } from '@app/common';

export type OcrItem = {
  url: string;
  text: string;
  error?: string;
};

@Entity('ag_ocr_jobs')
export class OcrJobEntity {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ name: 'biz_code', type: 'varchar', length: 64 })
  bizCode: string;

  @Column({ name: 'account_id', type: 'uuid' })
  accountId: string;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: string;

  @Column({ name: 'image_urls', type: 'jsonb' })
  imageUrls: string[];

  /** plain 只留文字，markdown 保留版式。旧任务没有这一列时按纯文字处理。 */
  @Column({ type: 'varchar', length: 16, default: 'plain' })
  format: string;

  @Column({ type: 'jsonb', nullable: true })
  result: { items: OcrItem[]; usage?: ModelUsage } | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}
