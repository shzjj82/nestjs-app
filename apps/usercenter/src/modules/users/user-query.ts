import { Repository } from 'typeorm';
import { UserEntity } from '../../entities';

const MATCH_KEYWORD = `(u.nickname ILIKE :kw OR u.phone ILIKE :kw OR u.email ILIKE :kw OR EXISTS (
  SELECT 1 FROM uc_accounts a WHERE a.user_id = u.id AND a.identifier ILIKE :kw
))`;

const MATCH_ROLES = `EXISTS (
  SELECT 1 FROM uc_accounts a
  JOIN uc_account_roles ar ON ar.account_id = a.id
  JOIN uc_roles r ON r.id = ar.role_id
  WHERE a.user_id = u.id AND r.code IN (:...roleCodes)
)`;

export async function searchUsers(
  users: Repository<UserEntity>,
  opts: {
    keyword?: string;
    roleCodes: string[];
    statuses: number[];
    skip: number;
    take: number;
  },
): Promise<{ rows: UserEntity[]; total: number }> {
  const qb = users.createQueryBuilder('u').orderBy('u.createdAt', 'DESC');
  if (opts.statuses.length > 0) {
    qb.andWhere('u.status IN (:...statuses)', { statuses: opts.statuses });
  }
  if (opts.keyword) {
    qb.andWhere(MATCH_KEYWORD, { kw: `%${opts.keyword}%` });
  }
  if (opts.roleCodes.length > 0) {
    qb.andWhere(MATCH_ROLES, { roleCodes: opts.roleCodes });
  }
  const total = await qb.clone().getCount();
  const rows = await qb.skip(opts.skip).take(opts.take).getMany();
  return { rows, total };
}
