import type {
  AgentChatAttachment,
  AgentChatRole,
  AgentRagSource,
  AgentTurnTrace,
} from '@app/common';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ConversationEntity } from './conversation.entity';

@Entity('ag_messages')
@Index('ag_messages_conversation_created_idx', ['conversationId', 'createdAt'])
export class ConversationMessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId: string;

  @ManyToOne(() => ConversationEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'conversation_id' })
  conversation: ConversationEntity;

  @Column({ type: 'varchar', length: 16 })
  role: AgentChatRole;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'jsonb', nullable: true })
  attachments: AgentChatAttachment[] | null;

  @Column({ type: 'jsonb', nullable: true })
  sources: AgentRagSource[] | null;

  /** 深度模式的思考、步骤和回放消息。快速模式为空。 */
  @Column({ type: 'jsonb', nullable: true })
  trace: AgentTurnTrace | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
