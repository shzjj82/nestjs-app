import { ragHitRelative, ragHitScore } from '../../ai/env';
import { PROMPT_CODES, type PromptCode } from '../prompts/codes';
import { asksForOutsideDefinition } from './intent';

type RagHit = {
  title: string;
  slug: string;
  content: string;
  sourceType: string;
  score: number;
  sourceName?: string;
};

export type RagPolicy<T extends RagHit> = {
  /** grounded：分数够，只准用资料。general：分数不够，允许标明后的通用知识。 */
  mode: 'grounded' | 'general';
  sources: T[];
  promptCode: PromptCode;
  context: string;
};

/** 给模型和界面看的来源类型，不用 editorjs 这类存储名。 */
export function sourceKindLabel(sourceType: string): string {
  switch (sourceType) {
    case 'editorjs':
      return '页面正文';
    case 'image':
      return '图片';
    case 'todo':
      return '待办';
    case 'doc':
    case 'docx':
      return 'Word';
    case 'xls':
    case 'xlsx':
    case 'csv':
      return 'Excel';
    case 'pdf':
      return 'PDF';
    case 'txt':
      return '文本';
    default:
      return '文件';
  }
}

/** 出处该跳到页面，还是文件、图片。 */
export function sourcePlace(item: { title: string; sourceType: string; sourceName?: string }): string {
  if (item.sourceType === 'editorjs') {
    return item.title ? `页面「${item.title}」` : '页面';
  }
  if (item.sourceType === 'image') {
    return '图片';
  }
  if (item.sourceType === 'todo') {
    return '待办';
  }
  const name = item.sourceName?.trim();
  return name ? `文件「${name}」` : '文件';
}

export function ragContextAppendix(
  sources: Array<{
    title: string;
    slug: string;
    content: string;
    sourceType: string;
    sourceName?: string;
  }>,
): string {
  if (!sources.length) {
    return '';
  }
  const blocks = sources.map((item, index) => {
    const label = item.title || item.slug || `文档${index + 1}`;
    const kind = sourceKindLabel(item.sourceType);
    return `### [${index + 1}] ${label}\n类型：${kind}\n定位：${sourcePlace(item)}\n引用格式：（《${label}》，${kind}）\n${item.content}`;
  });
  return `【参考资料】\n${blocks.join('\n\n')}`;
}

/**
 * 最高分够线才当作有依据。够线之后按相对最高分留片段，
 * 避免 0.5 的绝对线把紧跟在后面的正确答案丢掉。
 */
export function applyRagPolicy<T extends RagHit>(sources: T[], query = ''): RagPolicy<T> {
  const ranked = [...sources].sort((a, b) => Number(b.score) - Number(a.score));
  const top = ranked[0];
  const topScore = Number(top?.score);
  if (!top || !Number.isFinite(topScore) || topScore < ragHitScore()) {
    return {
      mode: 'general',
      sources: [],
      promptCode: PROMPT_CODES.chatRagGeneral,
      context: '',
    };
  }
  const floor = topScore * ragHitRelative();
  const grounded = ranked.filter((item) => Number(item.score) >= floor);
  return {
    mode: 'grounded',
    sources: grounded,
    promptCode: asksForOutsideDefinition(query)
      ? PROMPT_CODES.chatRagGroundedOutside
      : PROMPT_CODES.chatRagGrounded,
    context: ragContextAppendix(grounded),
  };
}
