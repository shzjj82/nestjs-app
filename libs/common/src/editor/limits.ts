import { httpJsonLimitBytes, mqttMaxPacketBytes } from '../infra/env';
import { rpcFail } from '../rpc/parse';

/** 与 doc_documents / wiki_op_events 列宽一致 */
export const DOC_TITLE_MAX = 200;
export const DOC_COVER_URL_MAX = 500;
export const DOC_SLUG_MAX = 80;
/** 与 doc_categories.hint 列宽一致 */
export const CATEGORY_HINT_MAX = 128;

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** MQTT 主题、Nest 信封和会话字段预留，避免贴着 broker 上限发包 */
export const MQTT_ENVELOPE_RESERVE_BYTES = 64 * 1024;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function requireUuid(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    rpcFail(400, `${label} 必填`);
  }
  if (!UUID_RE.test(text)) {
    rpcFail(400, `${label} 无效`);
  }
  return text;
}

export function optionalUuid(
  value: unknown,
  label: string,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  return requireUuid(String(value), label);
}

export function assertMaxLength(value: string, max: number, label: string) {
  if (value.length > max) {
    rpcFail(400, `${label} 不能超过 ${max} 字`);
  }
}

export function jsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
}

/** 文档正文上限：不超过 HTTP JSON，且给 MQTT 信封留空 */
export function docBodyMaxBytes(): number {
  const cap = Math.min(httpJsonLimitBytes(), mqttMaxPacketBytes());
  return Math.max(1, cap - MQTT_ENVELOPE_RESERVE_BYTES);
}

export function assertDocBodySize(body: unknown) {
  if (jsonByteLength(body) > docBodyMaxBytes()) {
    rpcFail(400, '正文过大', 'BODY_TOO_LARGE');
  }
}

export function mqttPayloadMaxBytes(): number {
  return Math.max(1, mqttMaxPacketBytes() - MQTT_ENVELOPE_RESERVE_BYTES);
}
