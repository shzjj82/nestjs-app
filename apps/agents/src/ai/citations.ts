export type WebCitation = {
  url: string;
  title: string;
};

/** 从 DeepSeek 末包 annotations / server_tool_calls 里抽出网页出处。 */
export function citationsFromPayload(payload: unknown): WebCitation[] {
  const found: WebCitation[] = [];
  const seen = new Set<string>();
  walk(payload, found, seen);
  return found;
}

export function appendWebCitations(reply: string, citations: WebCitation[]): string {
  const missing = citations.filter((item) => item.url && !reply.includes(item.url));
  if (!missing.length) {
    return reply;
  }
  const lines = missing.map((item) => {
    const title = item.title.replace(/[\[\]]/g, '').trim() || item.url;
    return `- [${title}](${item.url})`;
  });
  return `${reply.trim()}\n\n${lines.join('\n')}`;
}

function walk(value: unknown, found: WebCitation[], seen: Set<string>) {
  if (!value) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      walk(item, found, seen);
    }
    return;
  }
  if (typeof value !== 'object') {
    return;
  }
  const record = value as Record<string, unknown>;
  const citation = record.url_citation;
  if (citation && typeof citation === 'object') {
    push(citation as Record<string, unknown>, found, seen);
  }
  if (typeof record.url === 'string') {
    push(record, found, seen);
  }
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === 'object') {
      walk(nested, found, seen);
    }
  }
}

function push(record: Record<string, unknown>, found: WebCitation[], seen: Set<string>) {
  const url = typeof record.url === 'string' ? record.url.trim() : '';
  if (!/^https?:\/\//i.test(url) || seen.has(url)) {
    return;
  }
  seen.add(url);
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  found.push({ url, title });
}
