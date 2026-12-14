import { Repository } from 'typeorm';
import { PLATFORM_BIZ_CODE } from '@app/common';
import { RoleEntity } from '../../entities';

/** 平台范围的角色：没有业务，或挂在平台业务上。 */
export function platformRolesByCodes(
  roles: Repository<RoleEntity>,
  codes: string[],
): Promise<RoleEntity[]> {
  if (!codes.length) {
    return Promise.resolve([]);
  }
  return roles
    .createQueryBuilder('r')
    .leftJoin('r.business', 'b')
    .where('r.code IN (:...codes)', { codes })
    .andWhere('(r.business_id IS NULL OR b.code = :platform)', { platform: PLATFORM_BIZ_CODE })
    .getMany();
}

/** 某个业务下、指定 code 的角色。 */
export function businessRolesByCodes(
  roles: Repository<RoleEntity>,
  bizCode: string,
  codes: string[],
): Promise<RoleEntity[]> {
  if (!codes.length) {
    return Promise.resolve([]);
  }
  return roles
    .createQueryBuilder('r')
    .innerJoin('r.business', 'b')
    .where('b.code = :bizCode', { bizCode })
    .andWhere('r.code IN (:...codes)', { codes })
    .getMany();
}
