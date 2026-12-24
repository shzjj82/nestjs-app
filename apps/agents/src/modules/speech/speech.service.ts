import { Injectable } from '@nestjs/common';
import { asRecord, optionalString, rpcFail } from '@app/common';
import { asrConfigured } from '../../ai/env';
import { asrTimeoutMs, requestAsrText } from './asr-client';
import { parseAsrAudio } from './asr-validate';

@Injectable()
export class SpeechService {
  async transcribe(payload: unknown) {
    requireCaller(payload);
    if (!asrConfigured()) {
      rpcFail(503, 'AI_NOT_CONFIGURED');
    }
    const audio = parseAsrAudio(payload);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), asrTimeoutMs());
    try {
      const recognized = await requestAsrText(audio, controller.signal);
      if (!recognized.text) {
        rpcFail(502, 'ASR_EMPTY');
      }
      return {
        text: recognized.text,
        ...(recognized.durationMs != null ? { durationMs: recognized.durationMs } : {}),
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        rpcFail(504, 'ASR_TIMEOUT');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

function requireCaller(payload: unknown): void {
  const body = asRecord(payload);
  const bizCode = optionalString(body._bizCode);
  const accountId = optionalString(asRecord(body._session).accountId);
  if (!bizCode) {
    rpcFail(400, '缺少业务标识');
  }
  if (!accountId) {
    rpcFail(401, '请使用账户登录后再识别');
  }
}
