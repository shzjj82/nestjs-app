import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { InjectDataSource } from '@nestjs/typeorm';
import { REDIS, WIKI_CLIENT, type AgentRagSource } from '@app/common';
import type Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { OcrService } from '../ocr/ocr.service';
import { deleteChunksByDocId, deleteChunksBySource, deleteChunksFromPayload } from './delete-chunks';
import { EmbeddingService } from './embedding.service';
import { indexDocument } from './index-doc';
import { RagPort, type ChatTodo } from './rag-port';
import {
  docExtrasForAgent,
  searchChunks,
  searchChunksForChat,
  searchDocsForAgent,
} from './search-chunks';
import { listTodosForChat as askWikiTodos } from './wiki-scope';

@Injectable()
export class RagService extends RagPort implements OnModuleInit {
  private readonly logger = new Logger('AgentsRag');

  constructor(
    private readonly embedding: EmbeddingService,
    private readonly ocr: OcrService,
    @InjectDataSource() private readonly db: DataSource,
    @Inject(WIKI_CLIENT) private readonly wiki: ClientProxy,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    super();
  }

  async onModuleInit() {
    await this.wiki.connect();
  }

  status() {
    return {
      enabled: this.embedding.configured(),
      embeddingModel: this.embedding.model(),
      embeddingDim: this.embedding.dim(),
    };
  }

  indexDocument(payload: unknown): Promise<{ chunks: number }> {
    return indexDocument(
      {
        logger: this.logger,
        embedding: this.embedding,
        ocr: this.ocr,
        db: this.db,
        wiki: this.wiki,
      },
      payload,
    );
  }

  deleteByDocId(docId: string): Promise<{ deleted: number }> {
    return deleteChunksByDocId(this.db, docId);
  }

  deleteFromPayload(payload: unknown): Promise<{ deleted: number }> {
    return deleteChunksFromPayload(this.db, payload);
  }

  deleteBySource(payload: unknown): Promise<{ deleted: number }> {
    return deleteChunksBySource(this.db, this.logger, payload);
  }

  search(payload: unknown): Promise<{ items: AgentRagSource[] }> {
    return searchChunks(
      { embedding: this.embedding, db: this.db, wiki: this.wiki, redis: this.redis },
      payload,
    );
  }

  searchForChat(input: {
    payload: unknown;
    query: string;
    topK?: number;
  }): Promise<AgentRagSource[]> {
    return searchChunksForChat(
      {
        logger: this.logger,
        embedding: this.embedding,
        db: this.db,
        wiki: this.wiki,
        redis: this.redis,
      },
      input,
    );
  }

  listTodosForChat(input: {
    payload: unknown;
    status: string;
  }): Promise<{ available: boolean; items: ChatTodo[] }> {
    return askWikiTodos(this.wiki, this.logger, input);
  }

  searchDocsForAgent(input: { payload: unknown; query: string; limit?: number }): Promise<AgentRagSource[]> {
    return searchDocsForAgent(
      {
        logger: this.logger,
        embedding: this.embedding,
        db: this.db,
        wiki: this.wiki,
        redis: this.redis,
      },
      input,
    );
  }

  docExtrasForAgent(input: { appCode: string; docId: string }): Promise<string> {
    return docExtrasForAgent(this.db, input);
  }

  wikiClient(): ClientProxy {
    return this.wiki;
  }
}
