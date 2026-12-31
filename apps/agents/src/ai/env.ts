export function aiApiBase(): string {
  return (process.env.AI_API_BASE ?? 'https://api.deepseek.com').replace(/\/+$/, '');
}

export function aiApiKey(): string {
  return process.env.AI_API_KEY?.trim() ?? '';
}

export function aiModel(): string {
  return process.env.AI_MODEL?.trim() || 'deepseek-flash';
}

export function aiVisionModel(): string {
  return process.env.AI_VISION_MODEL?.trim() || 'deepseek-flash';
}

/**
 * OCR 默认与对话共用 DeepSeek 密钥。
 * 仍可用 AI_OCR_API_KEY 覆盖；都没有时索引跳过图片，识图接口返回 503。
 */
export function ocrApiBase(): string {
  const dedicated = process.env.AI_OCR_API_BASE?.trim();
  if (dedicated) {
    return dedicated.replace(/\/+$/, '');
  }
  return aiApiBase();
}

export function ocrApiKey(): string {
  return process.env.AI_OCR_API_KEY?.trim() || aiApiKey();
}

export function ocrModel(): string {
  return process.env.AI_OCR_MODEL?.trim() || 'deepseek-ocr';
}

export function ocrConfigured(): boolean {
  return Boolean(ocrApiKey());
}

export function asrConfigured(): boolean {
  return Boolean(aiApiKey());
}

/** embedding 可与 chat 分家（如 chat=DeepSeek、embedding=通义） */
export function aiEmbeddingApiBase(): string {
  const dedicated = process.env.AI_EMBEDDING_API_BASE?.trim();
  if (dedicated) {
    return dedicated.replace(/\/+$/, '');
  }
  return aiApiBase();
}

export function aiEmbeddingApiKey(): string {
  const dedicated = process.env.AI_EMBEDDING_API_KEY?.trim();
  if (dedicated) {
    return dedicated;
  }
  return aiApiKey();
}

export function aiEmbeddingModel(): string {
  return process.env.AI_EMBEDDING_MODEL?.trim() || 'text-embedding-3-small';
}

/** 须与 ag_rag_chunks.embedding 维度及迁移一致 */
export function aiEmbeddingDim(): number {
  const n = Number(process.env.AI_EMBEDDING_DIM ?? 1536);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1536;
}

export function aiTimeoutMs(): number {
  return positiveMs(process.env.AI_TIMEOUT_MS, 90_000);
}

function positiveMs(raw: string | undefined, fallback: number): number {
  const n = Number(raw ?? fallback);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function aiConfigured(): boolean {
  return Boolean(aiApiKey());
}

export function ragConfigured(): boolean {
  return Boolean(aiEmbeddingApiKey());
}

/**
 * 最高分达到这条线，才把这次检索当成「有依据」。
 * 只看第一条，不拿它逐条丢掉后面的片段。默认 0.5。
 */
export function ragHitScore(): number {
  const n = Number(process.env.RAG_HIT_SCORE ?? 0.5);
  return Number.isFinite(n) ? n : 0.5;
}

/**
 * 有依据时，保留不低于最高分这个比例的片段。
 * 默认 0.8。绝对阈值逐条过滤会把正确答案砍掉。
 */
export function ragHitRelative(): number {
  const n = Number(process.env.RAG_HIT_RELATIVE ?? 0.8);
  if (!Number.isFinite(n) || n <= 0 || n > 1) {
    return 0.8;
  }
  return n;
}

/**
 * 检索时直接按分数过滤的下限。
 * 未设置（默认）= 不启用过滤，搜索接口照旧返回 topK —— 保持既有行为。
 * 启用后：先把召回数放大再过滤，避免「先截断再过滤」把答案挡掉。
 */
export function ragMinScore(): number | null {
  const raw = process.env.RAG_MIN_SCORE?.trim();
  if (!raw) {
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return null;
  }
  return n;
}

/** 召回放大倍数：启用 minScore 时按此倍数多召回，再按分数筛回去 */
export function ragRecallFactor(): number {
  const n = Number(process.env.RAG_RECALL_FACTOR ?? 4);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
}

/**
 * 单篇文档最多索引多少块。默认 80 —— 与之前的写死值一致。
 * 调大意味着长文尾部也能被检索到，代价是向量条数与 embedding 成本上升。
 */
export function ragMaxChunksPerDoc(): number {
  const n = Number(process.env.RAG_MAX_CHUNKS_PER_DOC ?? 80);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 80;
}

/**
 * 是否按 Editor.js 块结构切分（保留标题路径，URL 不进向量）。
 * 默认开启。设为 0 回到按行拍平的旧切分。
 * 已入库的旧向量要重建索引后才会换成新切分。
 */
export function ragStructuredIndex(): boolean {
  return process.env.RAG_STRUCTURED_INDEX !== '0';
}

/**
 * 检索时只认 embedding_version >= 该值的向量。
 * 默认 0 = 不限制。
 * 完整切换流程：RAG_STRUCTURED_INDEX=1 重建索引 → 验证召回 → 把这里指到 1
 * → 旧向量自动下线；不满意就改回 0，立刻回到旧行为。
 */
export function ragMinVersion(): number {
  const n = Number(process.env.RAG_MIN_VERSION ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** DeepSeek 工具接口挂在 /v1/tools，对话 base 可能带或不带 /v1。 */
export function deepseekToolsUrl(
  kind: 'ocr' | 'asr' | 'search' | 'fetch',
  base = aiApiBase(),
): string {
  const origin = base.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return `${origin}/v1/tools/${kind}`;
}

/** 深度问答总开关。设为 0 后 status 不再声明支持，带 mode=deep 的请求回退到原来的快速流程。 */
export function agentEnabled(): boolean {
  return process.env.AI_AGENT_ENABLED !== '0';
}

export function agentMaxSteps(): number {
  return positiveInt(process.env.AI_AGENT_MAX_STEPS, 10);
}

export function agentTimeoutMs(): number {
  return positiveMs(process.env.AI_AGENT_TIMEOUT_MS, 300_000);
}

export function agentIdleMs(): number {
  return positiveMs(process.env.AI_AGENT_IDLE_MS, 90_000);
}

export function agentMaxPerAccount(): number {
  return positiveInt(process.env.AI_AGENT_MAX_PER_ACCOUNT, 2);
}

/** 深度问答默认推理等级：DeepSeek 原生支持 low / high / max，默认 high。 */
export function agentReasoningEffort(): 'low' | 'high' | 'max' {
  const raw = process.env.AI_AGENT_REASONING_EFFORT?.trim().toLowerCase();
  if (raw === 'low' || raw === 'minimal') {
    return 'low';
  }
  if (raw === 'max' || raw === 'xhigh' || raw === 'ultra') {
    return 'max';
  }
  return 'high';
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw ?? fallback);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
