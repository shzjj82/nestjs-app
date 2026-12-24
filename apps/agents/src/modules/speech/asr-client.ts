import { aiApiKey, aiTimeoutMs, deepseekToolsUrl } from '../../ai/env';
import type { AsrAudio } from './asr-validate';

export async function requestAsrText(
  audio: AsrAudio,
  signal?: AbortSignal,
): Promise<{ text: string; durationMs: number | null }> {
  const apiKey = aiApiKey();
  if (!apiKey) {
    throw new Error('AI_NOT_CONFIGURED');
  }
  const body = new FormData();
  body.set('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mime }), audio.filename);
  const res = await fetch(deepseekToolsUrl('asr'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
    body,
  });
  const raw = await res.text();
  let payload: { text?: unknown; duration_ms?: unknown; error?: unknown } = {};
  try {
    payload = raw.trim() ? (JSON.parse(raw) as typeof payload) : {};
  } catch {
    throw new Error('ASR_BAD_RESPONSE');
  }
  if (!res.ok || payload.error) {
    const detail =
      payload.error && typeof payload.error === 'object' && 'message' in payload.error
        ? String((payload.error as { message: unknown }).message)
        : raw.slice(0, 300);
    throw new Error(`ASR_${res.status}: ${detail}`);
  }
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const duration = Number(payload.duration_ms);
  return {
    text,
    durationMs: Number.isFinite(duration) && duration >= 0 ? Math.floor(duration) : null,
  };
}

export function asrTimeoutMs(): number {
  return Math.max(aiTimeoutMs(), 180_000);
}
