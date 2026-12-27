import { RpcException } from '@nestjs/microservices';
import {
  assertDocBodySize,
  assertMaxLength,
  CATEGORY_HINT_MAX,
  DOC_COVER_URL_MAX,
  DOC_TITLE_MAX,
  optionalUuid,
  requireUuid,
} from '../src/editor/limits';

describe('editor write limits', () => {
  const originalHttp = process.env.HTTP_JSON_LIMIT_BYTES;
  const originalMqtt = process.env.MQTT_MAX_PACKET_BYTES;

  afterEach(() => {
    restore('HTTP_JSON_LIMIT_BYTES', originalHttp);
    restore('MQTT_MAX_PACKET_BYTES', originalMqtt);
  });

  it('rejects overlong titles, cover urls and hints', () => {
    expect(() => assertMaxLength('a'.repeat(DOC_TITLE_MAX), DOC_TITLE_MAX, 'title')).not.toThrow();
    expect(() =>
      assertMaxLength('a'.repeat(DOC_TITLE_MAX + 1), DOC_TITLE_MAX, 'title'),
    ).toThrow(RpcException);
    expect(() =>
      assertMaxLength('a'.repeat(DOC_COVER_URL_MAX + 1), DOC_COVER_URL_MAX, 'coverUrl'),
    ).toThrow(/coverUrl 不能超过 500 字/);
    expect(() =>
      assertMaxLength('a'.repeat(CATEGORY_HINT_MAX + 1), CATEGORY_HINT_MAX, 'hint'),
    ).toThrow(/hint 不能超过 128 字/);
  });

  it('requires uuid ids and treats blank optional ids as null', () => {
    const id = 'aee2bd18-556c-4dfb-bb0f-b7d9560a1e80';
    expect(requireUuid(id, 'id')).toBe(id);
    expect(() => requireUuid('not-a-uuid', 'id')).toThrow(/id 无效/);
    expect(() => requireUuid('', 'id')).toThrow(/id 必填/);
    expect(optionalUuid(undefined, 'parentId')).toBeUndefined();
    expect(optionalUuid(null, 'parentId')).toBeNull();
    expect(() => optionalUuid('bad', 'parentId')).toThrow(/parentId 无效/);
  });

  it('rejects document bodies larger than the mqtt-safe budget', () => {
    process.env.HTTP_JSON_LIMIT_BYTES = '15728640';
    process.env.MQTT_MAX_PACKET_BYTES = '200000';
    expect(() => assertDocBodySize({ blocks: [] })).not.toThrow();
    expect(() =>
      assertDocBodySize({ blocks: [{ data: { text: 'x'.repeat(180000) } }] }),
    ).toThrow(/正文过大/);
  });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}
