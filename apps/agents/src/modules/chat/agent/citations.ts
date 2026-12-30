import type { AgentRagSource } from '@app/common';

/** 只保留回答里按约定格式点名的知识库出处。 */
export function citedSources(reply: string, sources: AgentRagSource[]): AgentRagSource[] {
  const picked: AgentRagSource[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const title = source.title.trim();
    if (!title || !reply.includes(`《${title}》`)) {
      continue;
    }
    if (seen.has(source.docId)) {
      continue;
    }
    seen.add(source.docId);
    picked.push(source);
  }
  return picked;
}
