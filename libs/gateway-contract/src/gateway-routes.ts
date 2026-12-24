import {
  AGENTS_CLIENT,
  DOCS_CLIENT,
  MQTT_PATTERNS,
  ORDER_CLIENT,
  NOTIFY_CLIENT,
  RECYCLE_CLIENT,
  UPLOAD_CLIENT,
  USER_CLIENT,
  WECHAT_CLIENT,
  WIKI_CLIENT,
  microserviceApiDocs,
  PERMISSIONS,
} from '@app/common';

export type GatewayAuth = 'jwt' | 'admin' | 'docs-key' | 'wiki-key' | 'upload-key';
export type GatewayHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * platform：仅接受 platform 业务会话（admin 控制台），并按用户功能点鉴权；
 * business：必须带已启用业务的 X-Biz-Code，token 属于该业务，且业务开通了该接口。
 *   功能点只针对业务层开放；业务内身份（客户 / 业务员 …）由下游服务限制。
 *   /wiki/* 例外：网关固定注入 bizCode=wiki，跳过按接口开通校验（编辑器单体产品）。
 *   /recycle/auth/* 例外：网关固定注入 bizCode=recycle，跳过按接口开通校验（回收独立登录）。
 * 未设置：不校验业务（健康检查、登出）。
 */
export type GatewayScope = 'platform' | 'business';

export interface GatewayRoute {
  method: GatewayHttpMethod;
  path: string;
  client: string;
  pattern: string;
  auth?: GatewayAuth[];
  permissions?: string[];
  override?: boolean;
  scope?: GatewayScope;
  /** 写在成功和失败响应上，公开分享快照用 no-store */
  cacheControl?: string;
}

export interface MatchedGatewayRoute extends GatewayRoute {
  params: Record<string, string>;
}

type RouteInput = Omit<GatewayRoute, 'scope'>;

function platform(route: RouteInput): GatewayRoute {
  return { ...route, auth: route.auth ?? ['jwt'], scope: 'platform' };
}

function business(route: RouteInput): GatewayRoute {
  return { ...route, scope: 'business' };
}

export const GATEWAY_ROUTES: GatewayRoute[] = [
  business({ method: 'POST', path: '/auth/register', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_REGISTER }),
  business({ method: 'POST', path: '/auth/login', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_LOGIN }),
  business({ method: 'POST', path: '/auth/wechat', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_WECHAT }),
  business({ method: 'POST', path: '/auth/alipay', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_ALIPAY }),
  business({ method: 'POST', path: '/auth/refresh', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_REFRESH }),
  { method: 'POST', path: '/auth/logout', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_LOGOUT },
  business({ method: 'POST', path: '/auth/login/qrcode', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_LOGIN_QR_CREATE }),
  business({ method: 'POST', path: '/auth/login/qrcode/scan', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_LOGIN_QR_SCAN }),
  business({ method: 'POST', path: '/auth/login/qrcode/confirm', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_LOGIN_QR_CONFIRM }),
  business({ method: 'GET', path: '/auth/login/qrcode/:ticket', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_LOGIN_QR_STATUS }),
  business({
    method: 'GET',
    path: '/auth/login/qrcode/:ticket/events',
    client: USER_CLIENT,
    pattern: MQTT_PATTERNS.AUTH_LOGIN_QR_STATUS,
    override: true,
  }),
  business({ method: 'GET', path: '/auth/me', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_ME, auth: ['jwt'] }),
  business({ method: 'POST', path: '/auth/bind-phone', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_BIND_PHONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/auth/change-password', client: USER_CLIENT, pattern: MQTT_PATTERNS.AUTH_CHANGE_PASSWORD, auth: ['jwt'] }),

  // wiki 编辑器产品登录：前端走 /wiki/auth/*，无需 X-Biz-Code（网关注入 wiki）
  business({ method: 'POST', path: '/wiki/auth/register', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_REGISTER }),
  business({ method: 'POST', path: '/wiki/auth/login', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_LOGIN }),
  business({ method: 'POST', path: '/wiki/auth/wechat', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_WECHAT }),
  business({ method: 'POST', path: '/wiki/auth/alipay', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_ALIPAY }),
  business({ method: 'POST', path: '/wiki/auth/refresh', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_REFRESH }),
  { method: 'POST', path: '/wiki/auth/logout', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_LOGOUT },
  business({ method: 'POST', path: '/wiki/auth/login/qrcode', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_LOGIN_QR_CREATE }),
  business({ method: 'POST', path: '/wiki/auth/login/qrcode/scan', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_LOGIN_QR_SCAN }),
  business({ method: 'POST', path: '/wiki/auth/login/qrcode/confirm', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_LOGIN_QR_CONFIRM }),
  business({ method: 'GET', path: '/wiki/auth/login/qrcode/:ticket', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_LOGIN_QR_STATUS }),
  business({
    method: 'GET',
    path: '/wiki/auth/login/qrcode/:ticket/events',
    client: WIKI_CLIENT,
    pattern: MQTT_PATTERNS.WIKI_AUTH_LOGIN_QR_STATUS,
    override: true,
  }),
  business({ method: 'GET', path: '/wiki/auth/me', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_ME, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/auth/bind-phone', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_BIND_PHONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/auth/change-password', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AUTH_CHANGE_PASSWORD, auth: ['jwt'] }),

  // 回收产品登录：前端走 /recycle/auth/*，无需 X-Biz-Code（网关注入 recycle）
  business({ method: 'POST', path: '/recycle/auth/register', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_REGISTER }),
  business({ method: 'POST', path: '/recycle/auth/login', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGIN }),
  business({ method: 'POST', path: '/recycle/auth/wechat', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_WECHAT }),
  business({ method: 'POST', path: '/recycle/auth/alipay', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_ALIPAY }),
  business({ method: 'POST', path: '/recycle/auth/refresh', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_REFRESH }),
  { method: 'POST', path: '/recycle/auth/logout', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGOUT },
  business({ method: 'POST', path: '/recycle/auth/login/qrcode', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGIN_QR_CREATE }),
  business({ method: 'POST', path: '/recycle/auth/login/qrcode/scan', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGIN_QR_SCAN }),
  business({ method: 'POST', path: '/recycle/auth/login/qrcode/confirm', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGIN_QR_CONFIRM }),
  business({ method: 'GET', path: '/recycle/auth/login/qrcode/:ticket', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGIN_QR_STATUS }),
  business({
    method: 'GET',
    path: '/recycle/auth/login/qrcode/:ticket/events',
    client: RECYCLE_CLIENT,
    pattern: MQTT_PATTERNS.RECYCLE_AUTH_LOGIN_QR_STATUS,
    override: true,
  }),
  business({ method: 'GET', path: '/recycle/auth/me', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_ME, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/auth/bind-phone', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_BIND_PHONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/auth/change-password', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_AUTH_CHANGE_PASSWORD, auth: ['jwt'] }),

  platform({ method: 'GET', path: '/users', client: USER_CLIENT, pattern: MQTT_PATTERNS.USER_FIND_ALL, permissions: [PERMISSIONS.USER_QUERY] }),
  platform({ method: 'GET', path: '/users/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.USER_FIND_ONE, permissions: [PERMISSIONS.USER_QUERY] }),
  platform({ method: 'POST', path: '/users', client: USER_CLIENT, pattern: MQTT_PATTERNS.USER_CREATE, permissions: [PERMISSIONS.USER_CREATE] }),
  platform({ method: 'PATCH', path: '/users/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.USER_UPDATE, permissions: [PERMISSIONS.USER_UPDATE] }),
  platform({ method: 'PATCH', path: '/accounts/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.ACCOUNT_UPDATE, permissions: [PERMISSIONS.USER_UPDATE] }),
  platform({ method: 'PUT', path: '/accounts/:id/roles', client: USER_CLIENT, pattern: MQTT_PATTERNS.ACCOUNT_ASSIGN_ROLES, permissions: [PERMISSIONS.USER_ASSIGN_ROLE] }),

  platform({ method: 'GET', path: '/businesses', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_FIND_ALL, permissions: [PERMISSIONS.BUSINESS_QUERY, PERMISSIONS.BUSINESS_MANAGE] }),
  platform({ method: 'GET', path: '/businesses/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_FIND_ONE, permissions: [PERMISSIONS.BUSINESS_QUERY, PERMISSIONS.BUSINESS_MANAGE] }),
  platform({ method: 'POST', path: '/businesses', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_CREATE, permissions: [PERMISSIONS.BUSINESS_MANAGE] }),
  platform({ method: 'PATCH', path: '/businesses/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_UPDATE, permissions: [PERMISSIONS.BUSINESS_MANAGE] }),
  platform({ method: 'PUT', path: '/businesses/:id/permissions', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_SET_PERMISSIONS, permissions: [PERMISSIONS.BUSINESS_MANAGE] }),
  platform({ method: 'GET', path: '/businesses/:id/members', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_MEMBER_FIND_ALL, permissions: [PERMISSIONS.BUSINESS_QUERY, PERMISSIONS.BUSINESS_MANAGE] }),
  platform({ method: 'PATCH', path: '/businesses/:id/members/:memberId', client: USER_CLIENT, pattern: MQTT_PATTERNS.BUSINESS_MEMBER_UPDATE, permissions: [PERMISSIONS.BUSINESS_MANAGE] }),

  platform({ method: 'GET', path: '/clients', client: USER_CLIENT, pattern: MQTT_PATTERNS.CLIENT_FIND_ALL, permissions: [PERMISSIONS.CLIENT_QUERY, PERMISSIONS.CLIENT_MANAGE] }),
  platform({ method: 'POST', path: '/clients', client: USER_CLIENT, pattern: MQTT_PATTERNS.CLIENT_CREATE, permissions: [PERMISSIONS.CLIENT_MANAGE] }),
  platform({ method: 'PATCH', path: '/clients/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.CLIENT_UPDATE, permissions: [PERMISSIONS.CLIENT_MANAGE] }),

  platform({ method: 'GET', path: '/roles', client: USER_CLIENT, pattern: MQTT_PATTERNS.ROLE_FIND_ALL, permissions: [PERMISSIONS.ROLE_QUERY, PERMISSIONS.ROLE_MANAGE] }),
  platform({ method: 'POST', path: '/roles', client: USER_CLIENT, pattern: MQTT_PATTERNS.ROLE_CREATE, permissions: [PERMISSIONS.ROLE_MANAGE] }),
  platform({ method: 'PATCH', path: '/roles/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.ROLE_UPDATE, permissions: [PERMISSIONS.ROLE_MANAGE] }),
  platform({ method: 'DELETE', path: '/roles/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.ROLE_DELETE, permissions: [PERMISSIONS.ROLE_MANAGE] }),
  platform({ method: 'PUT', path: '/roles/:id/permissions', client: USER_CLIENT, pattern: MQTT_PATTERNS.ROLE_SET_PERMISSIONS, permissions: [PERMISSIONS.ROLE_MANAGE] }),

  platform({ method: 'GET', path: '/permissions/export', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_EXPORT, permissions: [PERMISSIONS.PERMISSION_EXPORT], override: true }),
  platform({ method: 'GET', path: '/permissions/template', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_TEMPLATE, permissions: [PERMISSIONS.PERMISSION_EXPORT, PERMISSIONS.PERMISSION_IMPORT, PERMISSIONS.PERMISSION_MANAGE], override: true }),
  platform({ method: 'POST', path: '/permissions/import', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_IMPORT, permissions: [PERMISSIONS.PERMISSION_IMPORT], override: true }),
  platform({ method: 'GET', path: '/permissions', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_FIND_ALL, permissions: [PERMISSIONS.PERMISSION_QUERY, PERMISSIONS.PERMISSION_MANAGE] }),
  platform({ method: 'POST', path: '/permissions', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_CREATE, permissions: [PERMISSIONS.PERMISSION_MANAGE] }),
  platform({ method: 'PATCH', path: '/permissions/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_UPDATE, permissions: [PERMISSIONS.PERMISSION_MANAGE] }),
  platform({ method: 'DELETE', path: '/permissions/:id', client: USER_CLIENT, pattern: MQTT_PATTERNS.PERMISSION_DELETE, permissions: [PERMISSIONS.PERMISSION_MANAGE] }),

  business({ method: 'GET', path: '/wiki/teams', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_FIND_ALL, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/teams', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_CREATE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/teams/by-code/:code', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_PREVIEW, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/teams/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/wiki/teams/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_UPDATE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/teams/join', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_JOIN, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/teams/:id/code', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_REFRESH_CODE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/teams/:id/leave', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_LEAVE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/teams/:id/dissolve', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_DISSOLVE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/wiki/teams/:id/members/:accountId', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TEAM_MEMBER_UPDATE, auth: ['jwt'] }),

  business({ method: 'GET', path: '/orders', client: ORDER_CLIENT, pattern: MQTT_PATTERNS.ORDER_FIND_ALL }),
  business({ method: 'GET', path: '/orders/:id', client: ORDER_CLIENT, pattern: MQTT_PATTERNS.ORDER_FIND_ONE }),
  business({ method: 'POST', path: '/orders', client: ORDER_CLIENT, pattern: MQTT_PATTERNS.ORDER_CREATE, override: true }),

  ...docsContentRoutes('/docs/documents'),
  { method: 'GET', path: '/docs/health', client: DOCS_CLIENT, pattern: MQTT_PATTERNS.DOC_HEALTH },
  business({ method: 'GET', path: '/docs/categories', client: DOCS_CLIENT, pattern: MQTT_PATTERNS.DOC_CATEGORY_FIND_ALL }),
  business({ method: 'GET', path: '/docs/categories/:slug', client: DOCS_CLIENT, pattern: MQTT_PATTERNS.DOC_CATEGORY_FIND_SLUG }),
  business({ method: 'POST', path: '/docs/categories', client: DOCS_CLIENT, pattern: MQTT_PATTERNS.DOC_CATEGORY_CREATE, auth: ['jwt', 'docs-key'] }),
  business({ method: 'PUT', path: '/docs/categories/:id', client: DOCS_CLIENT, pattern: MQTT_PATTERNS.DOC_CATEGORY_UPDATE, auth: ['jwt', 'docs-key'] }),
  business({ method: 'DELETE', path: '/docs/categories/:id', client: DOCS_CLIENT, pattern: MQTT_PATTERNS.DOC_CATEGORY_DELETE, auth: ['jwt', 'docs-key'] }),

  ...wikiContentRoutes('/wiki/documents'),
  business({ method: 'POST', path: '/wiki/shares', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_CREATE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/shares', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/usage', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_USAGE_QUERY, auth: ['jwt'], cacheControl: 'no-store' }),
  business({ method: 'GET', path: '/wiki/shares/favorites', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_FAVORITE_LIST, auth: ['jwt'], cacheControl: 'no-store' }),
  business({ method: 'GET', path: '/wiki/shares/view/:token', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_VIEW, cacheControl: 'no-store' }),
  business({ method: 'GET', path: '/wiki/shares/view/:token/favorite', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_FAVORITE_READ, auth: ['jwt'], cacheControl: 'no-store' }),
  business({ method: 'POST', path: '/wiki/shares/view/:token/favorite', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_FAVORITE_ADD, auth: ['jwt'], cacheControl: 'no-store' }),
  business({ method: 'DELETE', path: '/wiki/shares/view/:token/favorite', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_FAVORITE_REMOVE, auth: ['jwt'], cacheControl: 'no-store' }),
  business({ method: 'POST', path: '/wiki/shares/view/:token/reshare', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_SHARE_RESHARE, cacheControl: 'no-store' }),
  { method: 'GET', path: '/wiki/health', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_HEALTH },
  business({ method: 'GET', path: '/wiki/categories', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_CATEGORY_FIND_ALL }),
  business({ method: 'GET', path: '/wiki/categories/:slug', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_CATEGORY_FIND_SLUG }),
  business({ method: 'POST', path: '/wiki/categories', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_CATEGORY_CREATE, auth: ['jwt', 'wiki-key'] }),
  business({ method: 'PUT', path: '/wiki/categories/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_CATEGORY_UPDATE, auth: ['jwt', 'wiki-key'] }),
  business({ method: 'DELETE', path: '/wiki/categories/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_CATEGORY_DELETE, auth: ['jwt', 'wiki-key'] }),

  business({ method: 'POST', path: '/upload', client: UPLOAD_CLIENT, pattern: MQTT_PATTERNS.UPLOAD_PUT, auth: ['jwt', 'upload-key'], override: true }),
  business({ method: 'POST', path: '/upload/async', client: UPLOAD_CLIENT, pattern: MQTT_PATTERNS.UPLOAD_ENQUEUE, auth: ['jwt', 'upload-key'], override: true }),
  { method: 'GET', path: '/upload/health', client: UPLOAD_CLIENT, pattern: MQTT_PATTERNS.UPLOAD_HEALTH },
  business({ method: 'GET', path: '/upload/jobs/:id', client: UPLOAD_CLIENT, pattern: MQTT_PATTERNS.UPLOAD_JOB, auth: ['jwt', 'upload-key'] }),
  business({ method: 'DELETE', path: '/upload/objects', client: UPLOAD_CLIENT, pattern: MQTT_PATTERNS.UPLOAD_DELETE, auth: ['jwt', 'upload-key'] }),
  // 编辑器门面：进 wiki，再由 wiki 调平台服务（旧 /upload 等路径不变）
  business({ method: 'POST', path: '/wiki/upload', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_UPLOAD_PUT, auth: ['jwt', 'upload-key'], override: true }),
  business({ method: 'POST', path: '/wiki/upload/async', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_UPLOAD_ENQUEUE, auth: ['jwt', 'upload-key'], override: true }),
  business({ method: 'GET', path: '/wiki/upload/jobs/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_UPLOAD_JOB, auth: ['jwt', 'upload-key'] }),
  business({ method: 'DELETE', path: '/wiki/upload/objects', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_UPLOAD_DELETE, auth: ['jwt', 'upload-key'] }),

  { method: 'GET', path: '/wechat/health', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_HEALTH },
  platform({ method: 'GET', path: '/wechat/miniprograms', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_MP_FIND_ALL, permissions: [PERMISSIONS.WECHAT_QUERY, PERMISSIONS.WECHAT_MANAGE] }),
  platform({ method: 'POST', path: '/wechat/miniprograms', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_MP_CREATE, permissions: [PERMISSIONS.WECHAT_MANAGE] }),
  platform({ method: 'PATCH', path: '/wechat/miniprograms/:id', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_MP_UPDATE, permissions: [PERMISSIONS.WECHAT_MANAGE] }),
  platform({ method: 'DELETE', path: '/wechat/miniprograms/:id', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_MP_DELETE, permissions: [PERMISSIONS.WECHAT_MANAGE] }),
  platform({ method: 'POST', path: '/wechat/qrcode', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_QRCODE, permissions: [PERMISSIONS.WECHAT_QRCODE], override: true }),
  business({ method: 'POST', path: '/wechat/phone', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_PHONE, auth: ['jwt'] }),
  // 订阅消息模板 ID 清单：公开（同目录），小程序拿去调 wx.requestSubscribeMessage；
  // 仍受 business scope 约束，必须带 X-Biz-Code
  business({ method: 'GET', path: '/wechat/subscribe-templates', client: WECHAT_CLIENT, pattern: MQTT_PATTERNS.WECHAT_SUBSCRIBE_TEMPLATES, auth: ['jwt'] }),

  { method: 'GET', path: '/recycle/health', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_HEALTH },
  business({ method: 'GET', path: '/recycle/me', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ME, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/policy/transitions', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_POLICY_TRANSITIONS, auth: ['jwt'] }),

  // 目录公开；订单/审批只需登录。功能点是业务开通的接口，不按用户勾选。
  business({ method: 'GET', path: '/recycle/cartridges', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_ALL }),
  business({ method: 'GET', path: '/recycle/cartridges/types', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_TYPES }),
  business({ method: 'POST', path: '/recycle/cartridges/types', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_TYPE_CREATE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/recycle/cartridges/types/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_TYPE_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/recycle/cartridges/types/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_TYPE_DELETE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/cartridges/brands', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_BRANDS }),
  business({ method: 'POST', path: '/recycle/cartridges/brands', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_BRAND_CREATE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/recycle/cartridges/brands/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_BRAND_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/recycle/cartridges/brands/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_BRAND_DELETE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/cartridges/models', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_MODELS }),
  business({ method: 'POST', path: '/recycle/cartridges/models', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_MODEL_CREATE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/recycle/cartridges/models/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_MODEL_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/recycle/cartridges/models/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_CATALOG_MODEL_DELETE, auth: ['jwt'] }),

  business({ method: 'GET', path: '/recycle/stores', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_FIND_ALL }),
  business({ method: 'GET', path: '/recycle/stores/nearby', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_NEARBY }),
  business({ method: 'POST', path: '/recycle/stores', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_CREATE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/stores/mine', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_MINE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/stores/bind', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_BIND, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/stores/:id/staff', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_STAFF, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/recycle/stores/:id/staff/:accountId', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_STAFF_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/recycle/stores/:id/staff/:accountId', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_UNBIND, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/stores/:id/qrcode', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_QRCODE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/stores/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_FIND_ONE }),
  business({ method: 'PATCH', path: '/recycle/stores/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/recycle/stores/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_STORE_DELETE, auth: ['jwt'] }),

  business({ method: 'GET', path: '/recycle/orders/mine', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_FIND_MINE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/staff', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_FIND_STAFF, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_FIND_ALL, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/orders', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_CREATE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/mine/:id/timeline', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_TIMELINE_MINE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/staff/:id/timeline', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_TIMELINE_STAFF, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/mine/:id/audit', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_AUDIT_MINE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/staff/:id/audit', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_AUDIT_STAFF, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/orders/mine/:id/actions/:action', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_ACTION_MINE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/orders/staff/:id/actions/:action', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_ACTION_STAFF, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/mine/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_FIND_MINE_ONE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/staff/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_FIND_STAFF_ONE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/orders/:id/actions/:action', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_ACTION, auth: ['jwt'] }),
  /** 订单本人拉取确认收款参数（mchId/appId/package），供 wx.requestMerchantTransfer */
  business({ method: 'GET', path: '/recycle/orders/:id/merchant-transfer', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_MERCHANT_TRANSFER, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/:id/timeline', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_TIMELINE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/orders/:id/audit', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_ORDER_AUDIT, auth: ['jwt'] }),

  business({ method: 'GET', path: '/recycle/approvals', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_APPROVAL_FIND_ALL, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/approvals/:id', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_APPROVAL_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/approvals/:id/decide', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_APPROVAL_DECIDE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/recycle/approvals/:id/cancel', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_APPROVAL_CANCEL, auth: ['jwt'] }),
  business({ method: 'GET', path: '/recycle/approvals/:id/records', client: RECYCLE_CLIENT, pattern: MQTT_PATTERNS.RECYCLE_APPROVAL_RECORDS, auth: ['jwt'] }),

  { method: 'GET', path: '/notifications/health', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_HEALTH },
  business({ method: 'GET', path: '/notifications/socket', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_SOCKET, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/notifications/unread-count', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_UNREAD_COUNT, auth: ['jwt'] }),
  business({ method: 'POST', path: '/notifications/read-all', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_READ_ALL, auth: ['jwt'] }),
  business({ method: 'GET', path: '/notifications', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/notifications/:id', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/notifications/:id/read', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_READ, auth: ['jwt'] }),
  platform({ method: 'POST', path: '/notifications', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_ADMIN_SEND, permissions: [PERMISSIONS.NOTIFY_SEND] }),
  // WebSocket 仍由网关挂载；REST 走 wiki 门面
  business({ method: 'GET', path: '/wiki/notifications/socket', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.NOTIFY_SOCKET, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/wiki/notifications/unread-count', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_NOTIFY_UNREAD_COUNT, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/notifications/read-all', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_NOTIFY_READ_ALL, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/notifications', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_NOTIFY_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/notifications/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_NOTIFY_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/notifications/:id/read', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_NOTIFY_READ, auth: ['jwt'] }),

  business({ method: 'GET', path: '/todos/open-count', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_OPEN_COUNT, auth: ['jwt'] }),
  business({ method: 'GET', path: '/todos', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_LIST, auth: ['jwt'] }),
  business({ method: 'POST', path: '/todos', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_CREATE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/todos/:id', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_UPDATE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/todos/:id/start', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_START, auth: ['jwt'] }),
  business({ method: 'POST', path: '/todos/:id/done', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_DONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/todos/:id/cancel', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_CANCEL, auth: ['jwt'] }),
  business({ method: 'POST', path: '/todos/:id/reopen', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_REOPEN, auth: ['jwt'] }),
  business({ method: 'GET', path: '/todos/:id/events', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_EVENT_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/todos/:id', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_FIND_ONE, auth: ['jwt'] }),
  platform({ method: 'POST', path: '/todos/assign', client: NOTIFY_CLIENT, pattern: MQTT_PATTERNS.TODO_ADMIN_CREATE, permissions: [PERMISSIONS.TODO_ASSIGN] }),
  business({ method: 'GET', path: '/wiki/op-logs', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_OP_LOG_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/todos/open-count', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_OPEN_COUNT, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/todos', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_LIST, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/todos', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_CREATE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/wiki/todos/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_UPDATE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/todos/:id/page', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_BIND_PAGE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/todos/:id/start', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_START, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/todos/:id/done', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_DONE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/todos/:id/cancel', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_CANCEL, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/todos/:id/reopen', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_REOPEN, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/wiki/todos/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_DELETE, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/todos/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_TODO_FIND_ONE, auth: ['jwt'] }),

  { method: 'GET', path: '/agents/health', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_HEALTH },
  business({ method: 'GET', path: '/agents/chat/status', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_CHAT_STATUS, auth: ['jwt'] }),
  business({ method: 'GET', path: '/agents/prompts/:code', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_PROMPT_FIND, auth: ['jwt'] }),
  business({ method: 'PUT', path: '/agents/prompts/:code', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_PROMPT_UPDATE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/agents/chat', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_CHAT, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/agents/conversations', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_CONVERSATION_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/agents/conversations/:id', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_CONVERSATION_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/agents/conversations/:id', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_CONVERSATION_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/agents/conversations/:id', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_CONVERSATION_DELETE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/agents/rag/search', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_RAG_SEARCH, auth: ['jwt'] }),
  business({ method: 'POST', path: '/agents/vision', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_VISION_PARSE, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/agents/ocr', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_OCR, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/agents/ocr/tasks', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_OCR_TASK_CREATE, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/agents/ocr/tasks/:id', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_OCR_TASK_FIND, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/agents/ocr/stream', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_OCR, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/agents/asr', client: AGENTS_CLIENT, pattern: MQTT_PATTERNS.AGENTS_ASR, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/wiki/agents/chat/status', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_CHAT_STATUS, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/agents/chat', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_CHAT, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/wiki/agents/conversations', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_CONVERSATION_LIST, auth: ['jwt'] }),
  business({ method: 'GET', path: '/wiki/agents/conversations/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_CONVERSATION_FIND_ONE, auth: ['jwt'] }),
  business({ method: 'PATCH', path: '/wiki/agents/conversations/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_CONVERSATION_UPDATE, auth: ['jwt'] }),
  business({ method: 'DELETE', path: '/wiki/agents/conversations/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_CONVERSATION_DELETE, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/agents/rag/search', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_RAG_SEARCH, auth: ['jwt'] }),
  business({ method: 'POST', path: '/wiki/agents/vision', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_VISION, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/wiki/agents/ocr', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_OCR, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/wiki/agents/ocr/tasks', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_OCR_TASK_CREATE, auth: ['jwt'], override: true }),
  business({ method: 'GET', path: '/wiki/agents/ocr/tasks/:id', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_OCR_TASK_FIND, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/wiki/agents/ocr/stream', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_OCR, auth: ['jwt'], override: true }),
  business({ method: 'POST', path: '/wiki/agents/asr', client: WIKI_CLIENT, pattern: MQTT_PATTERNS.WIKI_AGENTS_ASR, auth: ['jwt'], override: true }),
];

function docsContentRoutes(prefix: '/docs/documents'): GatewayRoute[] {
  const auth: GatewayAuth[] = ['jwt', 'docs-key'];
  const docs = (route: Omit<RouteInput, 'client'>) =>
    business({ ...route, client: DOCS_CLIENT });
  return [
    docs({ method: 'GET', path: `${prefix}/id/:id`, pattern: MQTT_PATTERNS.DOC_POST_FIND_ID, auth }),
    docs({ method: 'POST', path: `${prefix}/id/:id/children`, pattern: MQTT_PATTERNS.DOC_POST_CHILDREN, auth }),
    docs({ method: 'PUT', path: `${prefix}/id/:id/parent`, pattern: MQTT_PATTERNS.DOC_POST_REPARENT, auth }),
    docs({ method: 'GET', path: prefix, pattern: MQTT_PATTERNS.DOC_POST_FIND_ALL }),
    docs({ method: 'GET', path: `${prefix}/:slug`, pattern: MQTT_PATTERNS.DOC_POST_FIND_SLUG }),
    docs({ method: 'POST', path: prefix, pattern: MQTT_PATTERNS.DOC_POST_CREATE, auth }),
    docs({ method: 'PUT', path: `${prefix}/:id`, pattern: MQTT_PATTERNS.DOC_POST_UPDATE, auth }),
    docs({ method: 'DELETE', path: `${prefix}/:id`, pattern: MQTT_PATTERNS.DOC_POST_DELETE, auth }),
  ];
}

function wikiContentRoutes(prefix: '/wiki/documents'): GatewayRoute[] {
  const auth: GatewayAuth[] = ['jwt', 'wiki-key'];
  const wiki = (route: Omit<RouteInput, 'client'>) =>
    business({ ...route, client: WIKI_CLIENT });
  return [
    wiki({ method: 'GET', path: `${prefix}/id/:id`, pattern: MQTT_PATTERNS.WIKI_POST_FIND_ID, auth }),
    wiki({ method: 'POST', path: `${prefix}/id/:id/children`, pattern: MQTT_PATTERNS.WIKI_POST_CHILDREN, auth }),
    wiki({ method: 'PUT', path: `${prefix}/id/:id/parent`, pattern: MQTT_PATTERNS.WIKI_POST_REPARENT, auth }),
    wiki({ method: 'GET', path: prefix, pattern: MQTT_PATTERNS.WIKI_POST_FIND_ALL }),
    wiki({ method: 'GET', path: `${prefix}/:slug`, pattern: MQTT_PATTERNS.WIKI_POST_FIND_SLUG }),
    wiki({ method: 'POST', path: prefix, pattern: MQTT_PATTERNS.WIKI_POST_CREATE, auth }),
    wiki({ method: 'PUT', path: `${prefix}/:id`, pattern: MQTT_PATTERNS.WIKI_POST_UPDATE, auth }),
    wiki({ method: 'DELETE', path: `${prefix}/:id`, pattern: MQTT_PATTERNS.WIKI_POST_DELETE, auth }),
  ];
}

/** 业务开通接口时存的标识，如 `POST /auth/register` */
export function routeKey(route: Pick<GatewayRoute, 'method' | 'path'>): string {
  return `${route.method} ${route.path}`;
}

/** 各微服务应答接口文档（@ApiDoc）的 pattern；来自 MICROSERVICES 登记表 */
export const SERVICE_API_DOCS = microserviceApiDocs();

export interface BizApiCatalogItem {
  key: string;
  name: string;
  description: string | null;
  method: GatewayHttpMethod;
  path: string;
}

export interface BizServiceCatalogItem {
  service: string;
  label: string;
  /** 服务未应答时为 false，接口名称退化为 routeKey */
  online: boolean;
  apis: BizApiCatalogItem[];
}

export function bizApiKeys(): string[] {
  return GATEWAY_ROUTES.filter((route) => route.scope === 'business').map(routeKey);
}

export function normalizePath(path: string): string {
  if (!path || path === '/') {
    return '/';
  }
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

export function matchRoute(
  method: string,
  pathname: string,
): MatchedGatewayRoute | null {
  const verb = method.toUpperCase();
  const current = normalizePath(pathname);

  for (const route of GATEWAY_ROUTES) {
    if (route.method !== verb) {
      continue;
    }
    const params = matchPath(route.path, current);
    if (params) {
      return { ...route, params };
    }
  }
  return null;
}

function matchPath(
  pattern: string,
  pathname: string,
): Record<string, string> | null {
  const patternParts = normalizePath(pattern).split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (patternParts.length !== pathParts.length) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const token = patternParts[i];
    const value = pathParts[i];
    if (token.startsWith(':')) {
      params[token.slice(1)] = decodeURIComponent(value);
      continue;
    }
    if (token !== value) {
      return null;
    }
  }
  return params;
}
