import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import { ragMaxChunksPerDoc, ragStructuredIndex } from '../../ai/env';
import { OcrService } from '../ocr/ocr.service';
import { chunkInsert, type PreparedChunk } from './chunk-insert';
import { deleteChunksByDocId } from './delete-chunks';
import { EmbeddingService } from './embedding.service';
import { parseIndexPayload } from './payload';
import { chunkText } from './text/chunk';
import { chunkStructuredBlocks } from './text/chunk-structured';
import { editorJsBlocks } from './text/editorjs-blocks';
import {
  editorJsAttachments,
  editorJsImages,
  editorJsToText,
  editorJsUnresolvedAttachments,
} from './text/editorjs-text';
import { extractAttachmentTexts } from './text/attachment-text';
import { formatTodoIndexText, mergeRagTodos, todosFromEditorJs } from './text/todo-text';
import { effectiveIndexScope, pageTodosForIndex } from './wiki-scope';

type IndexPiece = {
  sourceType: string;
  sourceKey: string | null;
  text: string;
  path: string[];
  blockId: string | null;
  preChunked: boolean;
};

export async function indexDocument(
  deps: {
    logger: Logger;
    embedding: EmbeddingService;
    ocr: OcrService;
    db: DataSource;
    wiki: ClientProxy;
  },
  payload: unknown,
): Promise<{ chunks: number }> {
  const input = parseIndexPayload(payload);
  if (!deps.embedding.configured()) {
    deps.logger.warn(`skip index ${input.docId}: AI_NOT_CONFIGURED`);
    return { chunks: 0 };
  }

  const scope = await effectiveIndexScope(deps.wiki, deps.logger, input);
  input.authorId = scope.authorId;
  input.teamId = scope.teamId;
  input.visibility = scope.visibility === 'public' ? 'public' : 'private';

  const unresolved = editorJsUnresolvedAttachments(input.body);
  if (unresolved.length) {
    deps.logger.warn(
      `doc ${input.docId} skip attachments without public url: ${unresolved.join(', ')}`,
    );
  }
  const [attachmentTexts, imageTexts, remoteTodos] = await Promise.all([
    extractAttachmentTexts(editorJsAttachments(input.body), (images) =>
      deps.ocr.textsForEmbedded(images),
    ),
    deps.ocr.textsForIndex(editorJsImages(input.body)),
    pageTodosForIndex(deps.wiki, deps.logger, input),
  ]);
  const todoText = formatTodoIndexText(mergeRagTodos(remoteTodos, todosFromEditorJs(input.body)));
  const structured = ragStructuredIndex();
  const prepared = prepareChunks(input.body, input.title, input.summary, {
    structured,
    maxChunks: ragMaxChunksPerDoc(),
    attachmentTexts,
    imageTexts,
    todoText,
  });

  if (!prepared.length) {
    await deleteChunksByDocId(deps.db, input.docId);
    return { chunks: 0 };
  }

  const embeddingTexts = prepared.map((item) =>
    item.path.length ? `${item.path.join(' › ')}\n${item.content}` : item.content,
  );
  const vectors = await deps.embedding.embed(embeddingTexts);
  await deleteChunksByDocId(deps.db, input.docId);
  const now = new Date();
  const rows: Array<{ item: PreparedChunk; vec: number[] }> = [];
  for (let i = 0; i < prepared.length; i += 1) {
    const item = prepared[i]!;
    const vec = vectors[i];
    if (vec) {
      rows.push({ item, vec });
    }
  }
  if (rows.length) {
    const { sql, params } = chunkInsert(rows, input, structured, now);
    await deps.db.query(sql, params);
  }
  deps.logger.log(
    `indexed doc ${input.docId} chunks=${prepared.length} version=${structured ? 1 : 0}`,
  );
  return { chunks: prepared.length };
}

function prepareChunks(
  body: unknown,
  title: string,
  summary: string,
  input: {
    structured: boolean;
    maxChunks: number;
    attachmentTexts: Array<{ name: string; url: string; ext: string; text: string }>;
    imageTexts: Array<{ url: string; text: string }>;
    todoText: string;
  },
): PreparedChunk[] {
  const pieces: IndexPiece[] = [];
  if (input.structured) {
    for (const chunk of chunkStructuredBlocks(editorJsBlocks(body), { maxChunks: input.maxChunks })) {
      pieces.push({
        sourceType: 'editorjs',
        sourceKey: null,
        text: chunk.content,
        path: chunk.path,
        blockId: chunk.blockId,
        preChunked: true,
      });
    }
  } else {
    const bodyText = editorJsToText(body, title, summary);
    if (bodyText) {
      pieces.push({
        sourceType: 'editorjs',
        sourceKey: null,
        text: bodyText,
        path: [],
        blockId: null,
        preChunked: false,
      });
    }
  }
  for (const file of input.attachmentTexts) {
    pieces.push({
      sourceType: file.ext,
      sourceKey: file.url,
      text: `【附件：${file.name}】\n${file.text}`,
      path: [],
      blockId: null,
      preChunked: false,
    });
  }
  for (const image of input.imageTexts) {
    pieces.push({
      sourceType: 'image',
      sourceKey: image.url,
      text: image.text,
      path: [],
      blockId: null,
      preChunked: false,
    });
  }
  if (input.todoText) {
    pieces.push({
      sourceType: 'todo',
      sourceKey: null,
      text: input.todoText,
      path: [],
      blockId: null,
      preChunked: false,
    });
  }

  const prepared: PreparedChunk[] = [];
  let chunkIndex = 0;
  for (const piece of pieces) {
    if (piece.preChunked) {
      prepared.push({
        sourceType: piece.sourceType,
        sourceKey: piece.sourceKey,
        chunkIndex: chunkIndex++,
        content: piece.text,
        path: piece.path,
        blockId: piece.blockId,
      });
      continue;
    }
    for (const content of chunkText(piece.text, { maxChunks: input.maxChunks })) {
      prepared.push({
        sourceType: piece.sourceType,
        sourceKey: piece.sourceKey,
        chunkIndex: chunkIndex++,
        content,
        path: piece.path,
        blockId: piece.blockId,
      });
    }
  }
  return prepared;
}
