import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import {
  MQTT_PATTERNS,
  REDIS,
  USER_CLIENT,
  unwrapData,
  publishTeamIds,
  type TeamInfo,
  type TeamMemberInfo,
  type TeamRole,
  type UserAccountInfo,
} from '@app/common';
import type Redis from 'ioredis';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { Repository } from 'typeorm';
import { queryMemberships } from './team-query';
import { optionalString, requiredString, rpcFail } from '@app/common';
import { DocumentEntity } from '../documents/entity/document.entity';
import { TeamEntity } from './entity/team.entity';
import { TeamMemberEntity } from './entity/team-member.entity';
import { generateTeamCode } from './team-code';
import { canManageTeam, parseTeamRole } from './team-role';

export interface TeamScope {
  accountId: string;
  appCode: string;
  bizCode: string;
}

@Injectable()
export class TeamsService implements OnModuleInit {
  constructor(
    @InjectRepository(TeamEntity)
    private readonly teams: Repository<TeamEntity>,
    @InjectRepository(TeamMemberEntity)
    private readonly members: Repository<TeamMemberEntity>,
    @InjectRepository(DocumentEntity)
    private readonly documents: Repository<DocumentEntity>,
    @Inject(USER_CLIENT) private readonly users: ClientProxy,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async onModuleInit() {
    await this.users.connect();
  }

  async findAll(scope: TeamScope): Promise<TeamInfo[]> {
    this.assertScope(scope);
    const rows = await this.membershipRows(scope);
    return rows.map((row) => this.toInfo(row.team, row.role));
  }

  async findOne(scope: TeamScope, teamId: string) {
    this.assertScope(scope);
    const team = await this.requireTeam(teamId, scope.appCode, scope.bizCode);
    const me = await this.requireMember(team.id, scope.accountId);
    const members = await this.members.find({
      where: { teamId: team.id },
      order: { createdAt: 'ASC' },
    });
    const accounts = await this.loadAccounts(members.map((row) => row.accountId));
    return {
      team: this.toInfo(team, me.role),
      members: members.map((row) => this.toMember(row, accounts.get(row.accountId))),
    };
  }

  async create(scope: TeamScope, payload: Record<string, unknown>): Promise<TeamInfo> {
    this.assertScope(scope);
    const name = requiredString(payload.name, 'name');
    if (name.length > 64) {
      rpcFail(400, '团队名称不能超过 64 字');
    }
    const team = await this.teams.save(
      this.teams.create({
        appCode: scope.appCode,
        bizCode: scope.bizCode,
        code: await this.allocateCode(scope.appCode, scope.bizCode),
        name,
        description: optionalString(payload.description) ?? null,
        status: 1,
      }),
    );
    await this.members.save(
      this.members.create({
        teamId: team.id,
        accountId: scope.accountId,
        role: 'owner',
      }),
    );
    await this.refreshTeamIds(scope.accountId, team.appCode, team.bizCode);
    return this.toInfo(team, 'owner');
  }

  async updateProfile(scope: TeamScope, teamId: string, payload: Record<string, unknown>): Promise<TeamInfo> {
    this.assertScope(scope);
    const team = await this.requireTeam(teamId, scope.appCode, scope.bizCode);
    const actor = await this.requireMember(team.id, scope.accountId);
    if (!canManageTeam(actor.role)) {
      rpcFail(403, '只有拥有者可以修改团队资料');
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'name')) {
      const name = optionalString(payload.name);
      if (!name) {
        rpcFail(400, '团队名称不能为空');
      }
      if (name.length > 64) {
        rpcFail(400, '团队名称不能超过 64 字');
      }
      team.name = name;
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'description')) {
      const description = typeof payload.description === 'string' ? payload.description.trim() : '';
      if (description.length > 255) {
        rpcFail(400, '详情不能超过 255 字');
      }
      team.description = description || null;
    }
    await this.teams.save(team);
    return this.toInfo(team, actor.role);
  }

  /** 打开邀请链接时先看团队资料。不写入成员。 */
  async previewByCode(scope: TeamScope, code: string) {
    this.assertScope(scope);
    const team = await this.requireTeamByCode(code, scope.appCode, scope.bizCode);
    const existing = await this.members.findOne({
      where: { teamId: team.id, accountId: scope.accountId },
    });
    const memberCount = await this.members.count({ where: { teamId: team.id } });
    return {
      id: team.id,
      name: team.name,
      description: team.description,
      createdAt: team.createdAt.toISOString(),
      updatedAt: team.updatedAt.toISOString(),
      memberCount,
      alreadyMember: Boolean(existing),
      role: existing?.role ?? null,
    };
  }

  async join(scope: TeamScope, code: string): Promise<TeamInfo> {
    this.assertScope(scope);
    const team = await this.requireTeamByCode(code, scope.appCode, scope.bizCode);
    const existing = await this.members.findOne({
      where: { teamId: team.id, accountId: scope.accountId },
    });
    if (existing) {
      return this.toInfo(team, existing.role);
    }
    const row = await this.members.save(
      this.members.create({
        teamId: team.id,
        accountId: scope.accountId,
        role: 'user',
      }),
    );
    await this.touch(team);
    await this.refreshTeamIds(scope.accountId, team.appCode, team.bizCode);
    return this.toInfo(team, row.role);
  }

  async refreshCode(scope: TeamScope, teamId: string): Promise<TeamInfo> {
    this.assertScope(scope);
    const team = await this.requireTeam(teamId, scope.appCode, scope.bizCode);
    const actor = await this.requireMember(team.id, scope.accountId);
    if (!canManageTeam(actor.role)) {
      rpcFail(403, '只有拥有者可以刷新团队码');
    }
    team.code = await this.allocateCode(scope.appCode, scope.bizCode);
    await this.teams.save(team);
    return this.toInfo(team, actor.role);
  }

  async leave(scope: TeamScope, teamId: string) {
    this.assertScope(scope);
    const team = await this.requireTeam(teamId, scope.appCode, scope.bizCode);
    const me = await this.requireMember(team.id, scope.accountId);
    if (me.role === 'owner') {
      rpcFail(400, '拥有者请解散团队，不能退出');
    }
    await this.members.delete({ id: me.id });
    await this.touch(team);
    await this.refreshTeamIds(scope.accountId, team.appCode, team.bizCode);
    return { left: true as const, teamId: team.id };
  }

  /** 只有拥有者可以解散。成员不能退出又解散。文章退回作者个人页面。 */
  async dissolve(scope: TeamScope, teamId: string) {
    this.assertScope(scope);
    const team = await this.requireTeam(teamId, scope.appCode, scope.bizCode);
    const me = await this.requireMember(team.id, scope.accountId);
    if (!canManageTeam(me.role)) {
      rpcFail(403, '只有拥有者可以解散团队');
    }
    const members = await this.members.find({ where: { teamId: team.id } });
    await this.documents.update({ teamId: team.id }, { teamId: null });
    await this.teams.delete({ id: team.id });
    await Promise.all(
      members.map((row) => this.refreshTeamIds(row.accountId, team.appCode, team.bizCode)),
    );
    return { dissolved: true as const, teamId: team.id };
  }

  async setRole(
    scope: TeamScope,
    teamId: string,
    targetAccountId: string,
    roleRaw: unknown,
  ): Promise<TeamMemberInfo> {
    this.assertScope(scope);
    const role = parseTeamRole(roleRaw);
    const team = await this.requireTeam(teamId, scope.appCode, scope.bizCode);
    const actor = await this.requireMember(team.id, scope.accountId);
    if (!canManageTeam(actor.role)) {
      rpcFail(403, '只有拥有者可以调整成员角色');
    }
    const target = await this.members.findOne({
      where: { teamId: team.id, accountId: targetAccountId },
    });
    if (!target) {
      rpcFail(404, '成员不存在');
    }
    if (target.role === 'owner' && role !== 'owner') {
      await this.assertOtherOwner(team.id, target.accountId);
    }
    target.role = role;
    await this.members.save(target);
    await this.touch(team);
    await this.refreshTeamIds(target.accountId, team.appCode, team.bizCode);
    const accounts = await this.loadAccounts([target.accountId]);
    return this.toMember(target, accounts.get(target.accountId));
  }

  private readonly membershipCache = new Map<
    string,
    { expiresAt: number; items: Array<{ teamId: string; role: TeamRole }> }
  >();
  private readonly membershipInflight = new Map<
    string,
    Promise<Array<{ teamId: string; role: TeamRole }>>
  >();

  async memberships(scope: Pick<TeamScope, 'accountId' | 'appCode' | 'bizCode'>) {
    const appCode = normalizeAppCode(scope.appCode);
    const cacheKey = `${scope.accountId}:${appCode}:${scope.bizCode}`;
    const now = Date.now();
    const hit = this.membershipCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return { items: [...hit.items] };
    }
    let pending = this.membershipInflight.get(cacheKey);
    if (!pending) {
      pending = this.membershipRows({
        accountId: scope.accountId,
        appCode,
        bizCode: scope.bizCode,
      })
        .then((rows) => {
          const items = rows.map((row) => ({ teamId: row.teamId, role: row.role }));
          this.membershipCache.set(cacheKey, {
            expiresAt: Date.now() + 15_000,
            items,
          });
          return items;
        })
        .finally(() => {
          this.membershipInflight.delete(cacheKey);
        });
      this.membershipInflight.set(cacheKey, pending);
    }
    return { items: [...(await pending)] };
  }

  /** 查询团队全部成员的 accountId，用于文档变更实时通知 */
  async memberAccountIds(teamId: string): Promise<string[]> {
    if (!teamId) {
      return [];
    }
    const rows = await this.members.find({
      select: { accountId: true },
      where: { teamId },
    });
    return [...new Set(rows.map((row) => row.accountId).filter(Boolean))];
  }

  /** 把一组 accountId 映射为网关 WebSocket 订阅所用的 userId */
  async resolveUserIds(accountIds: readonly string[]): Promise<string[]> {
    const accounts = await this.loadAccounts([...accountIds]);
    const out = new Set<string>();
    for (const info of accounts.values()) {
      if (info.userId) {
        out.add(info.userId);
      }
    }
    return [...out];
  }

  private membershipRows(scope: TeamScope) {
    return queryMemberships(this.members, scope);
  }

  private async teamIdsOf(accountId: string, appCode: string, bizCode: string): Promise<string[]> {
    const rows = await this.membershipRows({ accountId, appCode, bizCode });
    return rows.map((row) => row.teamId);
  }

  /** 按数据库里的当前名单重写缓存。对话用的业务码钥匙单独重算，不把另一套范围抄过去。 */
  private async refreshTeamIds(accountId: string, appCode: string, bizCode: string) {
    const scopes = [{ accountId, appCode, bizCode }];
    if (appCode !== bizCode) {
      scopes.push({ accountId, appCode: bizCode, bizCode });
    }
    for (const scope of scopes) {
      const key = `${scope.accountId}:${normalizeAppCode(scope.appCode)}:${scope.bizCode}`;
      this.membershipCache.delete(key);
      this.membershipInflight.delete(key);
    }
    try {
      for (const scope of scopes) {
        const ids = await this.teamIdsOf(scope.accountId, scope.appCode, scope.bizCode);
        await publishTeamIds(this.redis, scope, ids);
      }
    } catch {
      // 重写失败时旧缓存会过期，下一次检索再向 wiki 要
    }
  }

  private assertScope(scope: TeamScope) {
    if (!scope.accountId || !scope.appCode || !scope.bizCode) {
      rpcFail(400, '团队作用域不完整');
    }
  }

  private async allocateCode(appCode: string, bizCode: string) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const code = generateTeamCode();
      const exists = await this.teams.findOne({ where: { appCode, bizCode, code } });
      if (!exists) {
        return code;
      }
    }
    rpcFail(500, '团队码生成失败');
  }

  private async touch(team: TeamEntity) {
    await this.teams.update(team.id, { updatedAt: () => 'CURRENT_TIMESTAMP' });
  }

  private async requireTeam(id: string, appCode: string, bizCode: string) {
    const team = await this.teams.findOne({ where: { id } });
    if (!team || team.status !== 1 || team.appCode !== appCode || team.bizCode !== bizCode) {
      rpcFail(404, '团队不存在');
    }
    return team;
  }

  private async requireTeamByCode(code: string, appCode: string, bizCode: string) {
    const normalized = code.trim().toUpperCase();
    const team = await this.teams.findOne({
      where: { code: normalized, appCode, bizCode },
    });
    if (!team || team.status !== 1) {
      rpcFail(404, '团队码无效');
    }
    return team;
  }

  private async requireMember(teamId: string, accountId: string) {
    const row = await this.members.findOne({ where: { teamId, accountId } });
    if (!row) {
      rpcFail(403, '你不在该团队中');
    }
    return row;
  }

  private async assertOtherOwner(teamId: string, accountId: string) {
    const owners = await this.members.find({ where: { teamId, role: 'owner' } });
    if (!owners.some((row) => row.accountId !== accountId)) {
      rpcFail(400, '请先指定其他拥有者');
    }
  }

  private async loadAccounts(ids: string[]): Promise<Map<string, UserAccountInfo>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) {
      return new Map();
    }
    try {
      const raw = await lastValueFrom(
        this.users
          .send(MQTT_PATTERNS.ACCOUNT_FIND_MANY, { ids: unique })
          .pipe(timeout(8000)),
      );
      const rows = unwrapData<UserAccountInfo[]>(raw);
      return new Map((Array.isArray(rows) ? rows : []).map((row) => [row.id, row]));
    } catch {
      return new Map();
    }
  }

  private toInfo(team: TeamEntity, role: TeamRole): TeamInfo {
    return {
      id: team.id,
      appCode: team.appCode,
      bizCode: team.bizCode,
      code: team.code,
      name: team.name,
      description: team.description,
      role,
      createdAt: team.createdAt.toISOString(),
      updatedAt: team.updatedAt.toISOString(),
    };
  }

  private toMember(row: TeamMemberEntity, account?: UserAccountInfo): TeamMemberInfo {
    return {
      id: row.id,
      accountId: row.accountId,
      accountType: account?.type ?? '',
      identifier: account?.identifier ?? '',
      role: row.role,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function normalizeAppCode(raw: string): string {
  return raw.trim();
}
