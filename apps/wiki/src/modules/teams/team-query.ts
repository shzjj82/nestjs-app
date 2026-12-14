import { Repository } from 'typeorm';
import { TeamMemberEntity } from './entity/team-member.entity';

/** 这个账户在指定应用、业务下仍有效的团队成员行，带上团队。 */
export function queryMemberships(
  members: Repository<TeamMemberEntity>,
  scope: { accountId: string; appCode: string; bizCode: string },
): Promise<TeamMemberEntity[]> {
  return members
    .createQueryBuilder('member')
    .innerJoinAndSelect('member.team', 'team')
    .where('member.accountId = :accountId', { accountId: scope.accountId })
    .andWhere('team.appCode = :appCode', { appCode: scope.appCode })
    .andWhere('team.bizCode = :bizCode', { bizCode: scope.bizCode })
    .andWhere('team.status = 1')
    .orderBy('team.createdAt', 'DESC')
    .getMany();
}
