import { asRecord } from '../rpc/parse';

/** 一次模型调用花掉的 token。字段用驼峰，和上游的 prompt_tokens 分开。 */
export type ModelUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export function addModelUsage(left: ModelUsage | null, right: ModelUsage | null): ModelUsage | null {
  if (!left) return right;
  if (!right) return left;
  return {
    promptTokens: left.promptTokens + right.promptTokens,
    completionTokens: left.completionTokens + right.completionTokens,
    totalTokens: left.totalTokens + right.totalTokens,
  };
}

/** 认 OpenAI 的 usage，也认已经转成驼峰的对象。没有有效数字就返回空。 */
export function readModelUsage(value: unknown): ModelUsage | null {
  const record = asRecord(value);
  const nested = record.usage;
  const usage = nested && typeof nested === 'object' ? asRecord(nested) : record;
  const prompt = count(usage.prompt_tokens ?? usage.promptTokens);
  const completion = count(usage.completion_tokens ?? usage.completionTokens);
  const total = count(usage.total_tokens ?? usage.totalTokens);
  if (prompt === null && completion === null && total === null) {
    return null;
  }
  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  const totalTokens = total ?? promptTokens + completionTokens;
  if (promptTokens + completionTokens + totalTokens <= 0) {
    return null;
  }
  return { promptTokens, completionTokens, totalTokens };
}

/** 从一段 SSE 文本里取最后一次 usage。流式结尾通常才带完整计数。 */
export function usageFromSseText(text: string): ModelUsage | null {
  let found: ModelUsage | null = null;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const usage = readModelUsage(JSON.parse(data) as unknown);
      if (usage) found = usage;
    } catch {
      // 半截 JSON 留给下一次拼接
    }
  }
  return found;
}

function count(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}
