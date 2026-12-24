import { rpcFail } from '@app/common';

export const ASR_MAX_BYTES = 8 * 1024 * 1024;
export const ASR_MAX_DURATION_MS = 120_000;

export type AsrAudio = {
  bytes: Buffer;
  filename: string;
  mime: string;
};

export function parseAsrAudio(payload: unknown): AsrAudio {
  const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const raw = typeof body.base64 === 'string' ? body.base64.trim() : '';
  if (!raw) {
    rpcFail(400, '请上传音频，字段名 file');
  }
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length) {
    rpcFail(400, '音频内容为空');
  }
  if (bytes.length > ASR_MAX_BYTES) {
    rpcFail(400, '音频不能超过 8 MiB');
  }
  const kind = detectAsrFormat(bytes);
  if (!kind) {
    rpcFail(400, '音频须为 16-bit PCM WAV 或 Ogg Opus');
  }
  if (kind === 'wav') {
    const duration = wavDurationMs(bytes);
    if (duration != null && duration > ASR_MAX_DURATION_MS) {
      rpcFail(400, '音频不能超过 120 秒');
    }
  }
  const filename =
    typeof body.filename === 'string' && body.filename.trim()
      ? body.filename.trim().slice(0, 180)
      : kind === 'ogg'
        ? 'speech.ogg'
        : 'speech.wav';
  return {
    bytes,
    filename,
    mime: kind === 'ogg' ? 'audio/ogg' : 'audio/wav',
  };
}

export function detectAsrFormat(bytes: Buffer): 'wav' | 'ogg' | null {
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') {
    return 'wav';
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'OggS') {
    return 'ogg';
  }
  return null;
}

/** 标准 PCM WAV 才能算出时长。解析失败时交给上游判断。 */
export function wavDurationMs(bytes: Buffer): number | null {
  if (bytes.length < 44) {
    return null;
  }
  const channels = bytes.readUInt16LE(22);
  const sampleRate = bytes.readUInt32LE(24);
  const bits = bytes.readUInt16LE(34);
  if (!channels || !sampleRate || bits !== 16) {
    return null;
  }
  const dataSize = findDataSize(bytes);
  if (dataSize == null) {
    return null;
  }
  const bytesPerSample = channels * (bits / 8);
  if (!bytesPerSample) {
    return null;
  }
  return Math.round((dataSize / bytesPerSample / sampleRate) * 1000);
}

function findDataSize(bytes: Buffer): number | null {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.subarray(offset, offset + 4).toString('ascii');
    const size = bytes.readUInt32LE(offset + 4);
    if (id === 'data') {
      return size;
    }
    offset += 8 + size + (size % 2);
  }
  return Math.max(0, bytes.length - 44);
}
