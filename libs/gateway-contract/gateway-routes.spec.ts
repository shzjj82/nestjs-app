import { MQTT_PATTERNS } from '@app/common';
import { matchRoute } from './src/gateway-routes';

describe('matchRoute', () => {
  it('matches public login route', () => {
    const route = matchRoute('POST', '/auth/login');
    expect(route?.pattern).toBe(MQTT_PATTERNS.AUTH_LOGIN);
    expect(route?.auth).toBeUndefined();
  });

  it('registers login qrcode routes and sse override', () => {
    expect(matchRoute('POST', '/auth/login/qrcode')?.pattern).toBe(
      MQTT_PATTERNS.AUTH_LOGIN_QR_CREATE,
    );
    expect(matchRoute('POST', '/auth/login/qrcode/scan')?.pattern).toBe(
      MQTT_PATTERNS.AUTH_LOGIN_QR_SCAN,
    );
    expect(matchRoute('POST', '/auth/login/qrcode/confirm')?.pattern).toBe(
      MQTT_PATTERNS.AUTH_LOGIN_QR_CONFIRM,
    );
    expect(matchRoute('GET', '/auth/login/qrcode/labc')?.pattern).toBe(
      MQTT_PATTERNS.AUTH_LOGIN_QR_STATUS,
    );
    expect(matchRoute('GET', '/auth/login/qrcode/labc/events')?.override).toBe(
      true,
    );
  });

  it('matches wechat and alipay login routes', () => {
    expect(matchRoute('POST', '/auth/wechat')?.pattern).toBe(
      MQTT_PATTERNS.AUTH_WECHAT,
    );
    expect(matchRoute('POST', '/auth/alipay')?.pattern).toBe(
      MQTT_PATTERNS.AUTH_ALIPAY,
    );
  });

  it('protects bind-phone with jwt', () => {
    const route = matchRoute('POST', '/auth/bind-phone');
    expect(route?.pattern).toBe(MQTT_PATTERNS.AUTH_BIND_PHONE);
    expect(route?.auth).toEqual(['jwt']);
  });

  it('protects change-password with jwt', () => {
    const route = matchRoute('POST', '/auth/change-password');
    expect(route?.pattern).toBe(MQTT_PATTERNS.AUTH_CHANGE_PASSWORD);
    expect(route?.auth).toEqual(['jwt']);
  });

  it('protects client admin routes', () => {
    const route = matchRoute('POST', '/clients');
    expect(route?.pattern).toBe(MQTT_PATTERNS.CLIENT_CREATE);
    expect(route?.auth).toEqual(['jwt']);
    expect(route?.permissions).toEqual(['client.manage']);
  });

  it('extracts path params', () => {
    const route = matchRoute('GET', '/users/u-1');
    expect(route?.pattern).toBe(MQTT_PATTERNS.USER_FIND_ONE);
    expect(route?.params).toEqual({ id: 'u-1' });
  });

  it('protects user list with jwt and permission', () => {
    const route = matchRoute('GET', '/users');
    expect(route?.auth).toEqual(['jwt']);
    expect(route?.permissions).toEqual(['user.query']);
  });

  it('marks permission export as override', () => {
    const route = matchRoute('GET', '/permissions/export');
    expect(route?.override).toBe(true);
    expect(route?.pattern).toBe(MQTT_PATTERNS.PERMISSION_EXPORT);
  });

  it('marks create order as override', () => {
    expect(matchRoute('POST', '/orders/shares')).toBeNull();
    expect(matchRoute('POST', '/orders/ocr')).toBeNull();
    const route = matchRoute('POST', '/orders');
    expect(route?.override).toBe(true);
  });

  it('returns null for unknown paths', () => {
    expect(matchRoute('GET', '/unknown')).toBeNull();
  });

  it('exposes public docs list and protects writes with docs-key', () => {
    expect(matchRoute('GET', '/docs/posts')).toBeNull();
    expect(matchRoute('GET', '/docs/documents')?.auth).toBeUndefined();
    expect(matchRoute('GET', '/docs/documents/hello-slug')?.pattern).toBe(
      MQTT_PATTERNS.DOC_POST_FIND_SLUG,
    );
    expect(matchRoute('POST', '/docs/documents')?.auth).toEqual(['jwt', 'docs-key']);
    expect(matchRoute('GET', '/docs/documents/id/abc')?.auth).toEqual([
      'jwt',
      'docs-key',
    ]);
    expect(matchRoute('GET', '/docs/documents')?.pattern).toBe(
      MQTT_PATTERNS.DOC_POST_FIND_ALL,
    );
    expect(matchRoute('POST', '/docs/documents')?.auth).toEqual(['jwt', 'docs-key']);
    expect(matchRoute('GET', '/docs/categories')?.auth).toBeUndefined();
    expect(matchRoute('PUT', '/docs/categories/abc')?.auth).toEqual(['jwt', 'docs-key']);
  });

  it('exposes wiki routes separately from docs', () => {
    expect(matchRoute('GET', '/wiki/documents')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_POST_FIND_ALL,
    );
    expect(matchRoute('POST', '/wiki/documents')?.auth).toEqual(['jwt', 'wiki-key']);
    expect(matchRoute('GET', '/wiki/documents/id/abc')?.client).toBe('WIKI_CLIENT');
    expect(matchRoute('PUT', '/wiki/categories/abc')?.auth).toEqual(['jwt', 'wiki-key']);
  });

  it('registers team routes only under /wiki/teams', () => {
    expect(matchRoute('POST', '/teams')).toBeNull();
    expect(matchRoute('GET', '/teams/by-code/AB12CD')).toBeNull();
    expect(matchRoute('POST', '/wiki/teams/team-1/dissolve')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_TEAM_DISSOLVE,
    );
    expect(matchRoute('POST', '/wiki/teams/team-1/dissolve')?.auth).toEqual(['jwt']);
    expect(matchRoute('GET', '/wiki/teams')?.client).toBe('WIKI_CLIENT');
    expect(matchRoute('POST', '/wiki/teams')?.pattern).toBe(MQTT_PATTERNS.WIKI_TEAM_CREATE);
    expect(matchRoute('PATCH', '/wiki/teams/team-1/members/acc-1')?.params).toEqual({
      id: 'team-1',
      accountId: 'acc-1',
    });
    expect(matchRoute('GET', '/wiki/teams/by-code/AB12CD')?.pattern).toBe(MQTT_PATTERNS.WIKI_TEAM_PREVIEW);
    expect(matchRoute('GET', '/wiki/teams/by-code/AB12CD')?.params).toEqual({ code: 'AB12CD' });
    expect(matchRoute('GET', '/wiki/teams/team-1')?.pattern).toBe(MQTT_PATTERNS.WIKI_TEAM_FIND_ONE);
    expect(matchRoute('PATCH', '/wiki/teams/team-1')?.pattern).toBe(MQTT_PATTERNS.WIKI_TEAM_UPDATE);
    expect(matchRoute('PATCH', '/wiki/teams/team-1')?.params).toEqual({ id: 'team-1' });
  });

  it('protects upload writes with upload-key and marks file posts as override', () => {
    expect(matchRoute('POST', '/upload')?.override).toBe(true);
    expect(matchRoute('POST', '/upload')?.auth).toEqual(['jwt', 'upload-key']);
    expect(matchRoute('POST', '/upload/async')?.pattern).toBe(
      MQTT_PATTERNS.UPLOAD_ENQUEUE,
    );
    expect(matchRoute('GET', '/upload/health')?.auth).toBeUndefined();
    expect(matchRoute('GET', '/upload/jobs/job-1')?.params).toEqual({
      id: 'job-1',
    });
    expect(matchRoute('DELETE', '/upload/objects')?.auth).toEqual([
      'jwt',
      'upload-key',
    ]);
    expect(matchRoute('POST', '/wiki/upload')?.override).toBe(true);
    expect(matchRoute('POST', '/wiki/upload')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_UPLOAD_PUT,
    );
  });

  it('routes wiki facade through WIKI_CLIENT (not direct platform clients)', () => {
    expect(matchRoute('POST', '/wiki/upload')?.client).toBe('WIKI_CLIENT');
    expect(matchRoute('POST', '/wiki/upload')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_UPLOAD_PUT,
    );
    expect(matchRoute('GET', '/wiki/todos/open-count')?.client).toBe('WIKI_CLIENT');
    expect(matchRoute('GET', '/wiki/todos/open-count')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_TODO_OPEN_COUNT,
    );
    expect(matchRoute('POST', '/wiki/todos/t-1/start')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_TODO_START,
    );
    expect(matchRoute('POST', '/wiki/todos/t-1/reopen')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_TODO_REOPEN,
    );
    expect(matchRoute('DELETE', '/wiki/todos/t-1')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_TODO_DELETE,
    );
    expect(matchRoute('DELETE', '/wiki/todos/t-1')?.auth).toEqual(['jwt']);
    expect(matchRoute('POST', '/todos/t-1/start')?.client).toBe('NOTIFY_CLIENT');
    expect(matchRoute('POST', '/todos/t-1/reopen')?.pattern).toBe(
      MQTT_PATTERNS.TODO_REOPEN,
    );
    expect(matchRoute('GET', '/wiki/notifications/unread-count')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_NOTIFY_UNREAD_COUNT,
    );
    expect(matchRoute('GET', '/wiki/agents/chat/status')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_AGENTS_CHAT_STATUS,
    );
    expect(matchRoute('POST', '/wiki/agents/chat')?.client).toBe('WIKI_CLIENT');
    expect(matchRoute('POST', '/wiki/agents/chat')?.override).toBe(true);
    // 旧路径仍直连平台
    expect(matchRoute('POST', '/upload')?.client).toBe('UPLOAD_CLIENT');
    expect(matchRoute('GET', '/todos')?.client).toBe('NOTIFY_CLIENT');
  });

  it('protects agents chat with jwt and marks the chat post as override', () => {
    expect(matchRoute('GET', '/agents/health')?.auth).toBeUndefined();
    expect(matchRoute('GET', '/agents/chat/status')?.auth).toEqual(['jwt']);
    expect(matchRoute('POST', '/agents/chat')?.override).toBe(true);
    expect(matchRoute('POST', '/agents/chat')?.pattern).toBe(MQTT_PATTERNS.AGENTS_CHAT);
    expect(matchRoute('GET', '/agents/conversations')?.pattern).toBe(
      MQTT_PATTERNS.AGENTS_CONVERSATION_LIST,
    );
    expect(matchRoute('GET', '/agents/conversations/c-1')?.pattern).toBe(
      MQTT_PATTERNS.AGENTS_CONVERSATION_FIND_ONE,
    );
    expect(matchRoute('PATCH', '/agents/conversations/c-1')?.pattern).toBe(
      MQTT_PATTERNS.AGENTS_CONVERSATION_UPDATE,
    );
    expect(matchRoute('DELETE', '/agents/conversations/c-1')?.pattern).toBe(
      MQTT_PATTERNS.AGENTS_CONVERSATION_DELETE,
    );
    expect(matchRoute('POST', '/agents/rag/search')?.auth).toEqual(['jwt']);
    expect(matchRoute('POST', '/agents/rag/search')?.pattern).toBe(MQTT_PATTERNS.AGENTS_RAG_SEARCH);
    expect(matchRoute('POST', '/wiki/agents/ocr')?.pattern).toBe(MQTT_PATTERNS.WIKI_AGENTS_OCR);
    expect(matchRoute('POST', '/wiki/agents/ocr/tasks')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_AGENTS_OCR_TASK_CREATE,
    );
    expect(matchRoute('GET', '/wiki/agents/ocr/tasks/job-1')?.params).toEqual({ id: 'job-1' });
    expect(matchRoute('POST', '/wiki/agents/ocr/stream')?.override).toBe(true);
    expect(matchRoute('POST', '/agents/vision')?.override).toBe(true);
    expect(matchRoute('POST', '/agents/vision')?.auth).toEqual(['jwt']);
    expect(matchRoute('POST', '/agents/vision')?.pattern).toBe(MQTT_PATTERNS.AGENTS_VISION_PARSE);
    expect(matchRoute('POST', '/agents/asr')?.override).toBe(true);
    expect(matchRoute('POST', '/agents/asr')?.pattern).toBe(MQTT_PATTERNS.AGENTS_ASR);
    expect(matchRoute('POST', '/wiki/agents/asr')?.pattern).toBe(MQTT_PATTERNS.WIKI_AGENTS_ASR);
    expect(matchRoute('POST', '/agents/chat/async')).toBeNull();
    expect(matchRoute('GET', '/agents/jobs/job-1')).toBeNull();
  });

  it('registers recycle catalog writes and store bind before :id', () => {
    expect(matchRoute('POST', '/recycle/cartridges/types')?.auth).toEqual(['jwt']);
    expect(matchRoute('PATCH', '/recycle/cartridges/models/m-1')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_CATALOG_MODEL_UPDATE,
    );
    expect(matchRoute('GET', '/recycle/me')?.auth).toEqual(['jwt']);
    expect(matchRoute('GET', '/recycle/me')?.pattern).toBe(MQTT_PATTERNS.RECYCLE_ME);
    expect(matchRoute('GET', '/recycle/orders/mine')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_ORDER_FIND_MINE,
    );
    expect(matchRoute('GET', '/recycle/orders/staff')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_ORDER_FIND_STAFF,
    );
    expect(matchRoute('GET', '/recycle/orders/mine/o-1')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_ORDER_FIND_MINE_ONE,
    );
    expect(matchRoute('GET', '/recycle/orders/mine/o-1')?.params).toEqual({
      id: 'o-1',
    });
    expect(
      matchRoute('GET', '/recycle/orders/o-1/timeline')?.pattern,
    ).toBe(MQTT_PATTERNS.RECYCLE_ORDER_TIMELINE);
    expect(
      matchRoute('GET', '/recycle/orders/o-1/audit')?.pattern,
    ).toBe(MQTT_PATTERNS.RECYCLE_ORDER_AUDIT);
    expect(
      matchRoute('POST', '/recycle/orders/staff/o-1/actions/receive')?.params,
    ).toEqual({ id: 'o-1', action: 'receive' });
    expect(matchRoute('GET', '/recycle/orders/o-1')?.params).toEqual({
      id: 'o-1',
    });
    expect(matchRoute('GET', '/recycle/stores')?.auth).toBeUndefined();
    expect(matchRoute('GET', '/recycle/stores/nearby')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_STORE_NEARBY,
    );
    expect(matchRoute('GET', '/recycle/stores/mine')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_STORE_MINE,
    );
    expect(matchRoute('POST', '/recycle/stores/bind')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_STORE_BIND,
    );
    expect(matchRoute('POST', '/recycle/stores/s-1/qrcode')?.pattern).toBe(
      MQTT_PATTERNS.RECYCLE_STORE_QRCODE,
    );
  });

  it('routes wiki shares and leaves public view uncached and unauthenticated', () => {
    expect(matchRoute('POST', '/wiki/shares')?.pattern).toBe(MQTT_PATTERNS.WIKI_SHARE_CREATE);
    expect(matchRoute('POST', '/wiki/shares')?.auth).toEqual(['jwt']);
    expect(matchRoute('GET', '/wiki/shares')?.auth).toEqual(['jwt']);
    expect(matchRoute('GET', '/wiki/shares')?.pattern).toBe(MQTT_PATTERNS.WIKI_SHARE_LIST);
    expect(matchRoute('GET', '/wiki/usage')?.pattern).toBe(MQTT_PATTERNS.WIKI_USAGE_QUERY);
    expect(matchRoute('GET', '/wiki/usage')?.auth).toEqual(['jwt']);
    expect(matchRoute('DELETE', '/wiki/shares/tok')).toBeNull();

    const view = matchRoute('GET', '/wiki/shares/view/tok');
    expect(view?.pattern).toBe(MQTT_PATTERNS.WIKI_SHARE_VIEW);
    expect(view?.auth).toBeUndefined();
    expect(view?.cacheControl).toBe('no-store');
    expect(view?.params).toEqual({ token: 'tok' });
    expect(view?.client).toBe('WIKI_CLIENT');
    const reshare = matchRoute('POST', '/wiki/shares/view/tok/reshare');
    expect(reshare?.pattern).toBe(MQTT_PATTERNS.WIKI_SHARE_RESHARE);
    expect(reshare?.auth).toBeUndefined();
    expect(reshare?.cacheControl).toBe('no-store');
    expect(reshare?.params).toEqual({ token: 'tok' });

    const list = matchRoute('GET', '/wiki/shares/favorites');
    expect(list?.pattern).toBe(MQTT_PATTERNS.WIKI_SHARE_FAVORITE_LIST);
    expect(list?.auth).toEqual(['jwt']);
    expect(list?.cacheControl).toBe('no-store');
    const read = matchRoute('GET', '/wiki/shares/view/tok/favorite');
    expect(read?.pattern).toBe(MQTT_PATTERNS.WIKI_SHARE_FAVORITE_READ);
    expect(read?.auth).toEqual(['jwt']);
    expect(read?.params).toEqual({ token: 'tok' });
    expect(matchRoute('POST', '/wiki/shares/view/tok/favorite')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_SHARE_FAVORITE_ADD,
    );
    expect(matchRoute('DELETE', '/wiki/shares/view/tok/favorite')?.pattern).toBe(
      MQTT_PATTERNS.WIKI_SHARE_FAVORITE_REMOVE,
    );
  });

  it('protects wechat miniprogram admin and qrcode override', () => {
    expect(matchRoute('GET', '/wechat/miniprograms')?.permissions).toEqual([
      'wechat.query',
      'wechat.manage',
    ]);
    expect(matchRoute('DELETE', '/wechat/miniprograms/mp-1')?.pattern).toBe(
      'wechat.mp.delete',
    );
    expect(matchRoute('POST', '/wechat/qrcode')?.override).toBe(true);
    expect(matchRoute('POST', '/wechat/qrcode')?.permissions).toEqual([
      'wechat.qrcode',
    ]);
  });
});
