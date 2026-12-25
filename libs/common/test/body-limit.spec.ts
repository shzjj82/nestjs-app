import { httpJsonLimitBytes, uploadMaxBytes } from '../src/infra/env';
import { applyHttpBodyLimit } from '../src/http/body-limit';

describe('http json body limit', () => {
  const original = process.env.HTTP_JSON_LIMIT_BYTES;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.HTTP_JSON_LIMIT_BYTES;
    } else {
      process.env.HTTP_JSON_LIMIT_BYTES = original;
    }
  });

  it('defaults to the upload max so document saves can exceed 100kb', () => {
    delete process.env.HTTP_JSON_LIMIT_BYTES;
    expect(httpJsonLimitBytes()).toBe(uploadMaxBytes());
    expect(httpJsonLimitBytes()).toBeGreaterThan(100 * 1024);
  });

  it('registers json and urlencoded parsers with the configured limit', () => {
    process.env.HTTP_JSON_LIMIT_BYTES = '2097152';
    const calls: Array<{ parser: string; options?: unknown }> = [];
    applyHttpBodyLimit({
      useBodyParser(parser, options) {
        calls.push({ parser, options });
      },
    });
    expect(calls).toEqual([
      { parser: 'json', options: { limit: 2097152 } },
      { parser: 'urlencoded', options: { limit: 2097152, extended: true } },
    ]);
  });
});
