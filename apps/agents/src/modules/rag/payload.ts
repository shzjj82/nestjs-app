import { asRecord, optionalString, requiredString } from '@app/common';

export type IndexPayload = {
  appCode: string;
  docId: string;
  slug: string;
  title: string;
  summary: string;
  body: unknown;
  authorId: string | null;
  teamId: string | null;
  visibility: 'private' | 'public';
};

export function parseIndexPayload(payload: unknown): IndexPayload {
  const data = asRecord(payload);
  const visibility = data.visibility === 'public' ? 'public' : 'private';
  return {
    appCode: requiredString(data.appCode ?? data._bizCode ?? data._appCode, 'appCode'),
    docId: requiredString(data.docId ?? data.id, 'docId'),
    slug: optionalString(data.slug) ?? '',
    title: optionalString(data.title) ?? '',
    summary: optionalString(data.summary) ?? '',
    body: data.body ?? { blocks: [] },
    authorId: optionalString(data.authorId) ?? null,
    teamId: optionalString(data.teamId) ?? null,
    visibility,
  };
}

export function sessionAccountId(payload: unknown): string | undefined {
  return optionalString(asRecord(asRecord(payload)._session).accountId);
}

export function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(n)));
}
