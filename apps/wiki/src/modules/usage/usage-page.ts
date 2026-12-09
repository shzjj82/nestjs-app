const DEFAULT_SIZE = 20;
const MAX_SIZE = 50;

export type UsageFileQuery =
  | { mode: 'none' }
  | { mode: 'legacy' }
  | { mode: 'page'; page: number; pageSize: number };

/** 不带 page 时沿用旧客户端的整表。files=0 只返回合计。page 从 1 开始。 */
export function usageFileQuery(payload: Record<string, unknown>): UsageFileQuery {
  const page = positive(payload.page);
  if (page > 0) {
    const requested = positive(payload.pageSize);
    return { mode: 'page', page, pageSize: Math.min(MAX_SIZE, requested || DEFAULT_SIZE) };
  }
  if (payload.files === 0 || payload.files === '0' || payload.files === false) {
    return { mode: 'none' };
  }
  return { mode: 'legacy' };
}

export function usagePageWindow(count: number, page: number, pageSize: number): { page: number; pageSize: number; pages: number; skip: number } {
  const pages = count > 0 ? Math.ceil(count / pageSize) : 1;
  const current = Math.min(page, pages);
  return { page: current, pageSize, pages, skip: (current - 1) * pageSize };
}

function positive(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.floor(n);
}
