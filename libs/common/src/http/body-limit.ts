import { httpJsonLimitBytes } from '../infra/env';

type BodyParserApp = {
  useBodyParser: (
    parser: 'json' | 'urlencoded',
    options?: { limit?: number | string; extended?: boolean },
  ) => unknown;
};

/** 必须在 listen/init 之前调用，这样会覆盖 Express 默认 100kb 解析器 */
export function applyHttpBodyLimit(app: BodyParserApp) {
  const limit = httpJsonLimitBytes();
  app.useBodyParser('json', { limit });
  app.useBodyParser('urlencoded', { limit, extended: true });
}
