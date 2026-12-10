/**
 * 结构化切分：以 Editor.js 的块为边界组装 chunk。
 *
 * 与旧版 chunkText 的差别：
 *   - 旧版把整篇拍平成文本行再切 —— 标题层级没了、嵌套列表平了、
 *     表格和代码块被从中间劈开；
 *   - 这里按块边界组装：同一标题路径下的连续块拼成一个 chunk，
 *     表格与代码块作为原子单独成块（绝不切开）。
 *
 * 每个 chunk 都带：
 *   path    所属标题路径（进 embedding 文本，也存列）
 *   blockId 来源块 id（Editor.js 短 hash），用于把结果锚回具体块
 */
import { splitPlain } from './chunk';
import type { StructuredBlock } from './editorjs-blocks';

export type StructuredChunk = {
  content: string;
  path: string[];
  blockId: string | null;
};

const DEFAULT_SIZE = 700;
const DEFAULT_OVERLAP = 80;

export function chunkStructuredBlocks(
  blocks: StructuredBlock[],
  opts?: { size?: number; overlap?: number; maxChunks?: number },
): StructuredChunk[] {
  const size = Math.max(80, opts?.size ?? DEFAULT_SIZE);
  const overlap = Math.min(Math.floor(size / 2), Math.max(0, opts?.overlap ?? DEFAULT_OVERLAP));
  const maxChunks = Math.max(1, opts?.maxChunks ?? 80);

  const out: StructuredChunk[] = [];

  for (const section of groupByPath(blocks)) {
    const path = section.path;

    // 原子块（表格 / 代码）单独成块，不与正文混在一起，也不切开
    for (const atomic of section.atomics) {
      pushChunk(out, {
        content: atomic.text,
        path,
        blockId: atomic.blockId,
      });
    }

    // 其余按块边界组装成 chunk
    let bucket = '';
    let bucketBlockId: string | null = null;
    for (const item of section.texts) {
      const text = item.text;
      if (!text) continue;
      if (!bucket) {
        bucket = text;
        bucketBlockId = item.blockId;
        continue;
      }
      const merged = `${bucket}\n${text}`;
      if (merged.length > size) {
        pushChunk(out, { content: bucket, path, blockId: bucketBlockId });
        bucket = text;
        bucketBlockId = item.blockId;
        continue;
      }
      bucket = merged;
    }
    if (bucket) {
      // 单块自身超长时才二次切分（按句号，带重叠）
      if (bucket.length > size) {
        for (const part of splitPlain(bucket, size, overlap)) {
          pushChunk(out, { content: part, path, blockId: bucketBlockId });
        }
      } else {
        pushChunk(out, { content: bucket, path, blockId: bucketBlockId });
      }
    }
  }

  if (out.length > maxChunks) {
    console.warn(
      `[rag] chunk 数量 ${out.length} 超过上限 ${maxChunks}，尾部内容不会被索引`,
    );
    return out.slice(0, maxChunks);
  }
  return out;
}

function pushChunk(out: StructuredChunk[], chunk: StructuredChunk) {
  if (chunk.content.trim()) {
    out.push(chunk);
  }
}

type Section = {
  path: string[];
  texts: Array<{ text: string; blockId: string | null }>;
  atomics: StructuredBlock[];
};

/** 相同标题路径的**连续**块归为一段；标题一变就开新段 */
function groupByPath(blocks: StructuredBlock[]): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  let currentKey = '';

  for (const item of blocks) {
    const key = item.path.join(' › ');
    if (!current || key !== currentKey) {
      current = { path: item.path, texts: [], atomics: [] };
      currentKey = key;
      sections.push(current);
    }
    if (item.atomic) {
      current.atomics.push(item);
    } else {
      current.texts.push({ text: item.text, blockId: item.blockId });
    }
  }
  return sections;
}
