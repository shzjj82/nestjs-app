import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 某个账号上传后仍留在存储里的文件。删除对象时删掉这一行。 */
@Entity('wiki_storage_objects')
@Index('ix_wiki_storage_account_created', ['accountId', 'createdAt'])
export class WikiStorageObjectEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'account_id', type: 'varchar', length: 64 })
  accountId!: string;

  @Column({ name: 'object_key', type: 'varchar', length: 512, unique: true })
  objectKey!: string;

  @Column({ type: 'varchar', length: 200 })
  name!: string;

  @Column({ type: 'bigint' })
  size!: string;

  @Column({ name: 'content_type', type: 'varchar', length: 200 })
  contentType!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
