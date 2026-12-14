import { Repository } from 'typeorm';
import { WikiOpEventEntity } from '../../entities';

export async function listOpEvents(
  events: Repository<WikiOpEventEntity>,
  opts: {
    bizCode: string;
    resourceType?: string;
    resourceId?: string;
    actorId?: string;
    action?: string;
    skip: number;
    take: number;
  },
): Promise<[WikiOpEventEntity[], number]> {
  const qb = events
    .createQueryBuilder('e')
    .where('e.biz_code = :bizCode', { bizCode: opts.bizCode })
    .orderBy('e.created_at', 'DESC')
    .skip(opts.skip)
    .take(opts.take);
  if (opts.resourceType) {
    qb.andWhere('e.resource_type = :resourceType', { resourceType: opts.resourceType });
  }
  if (opts.resourceId) {
    qb.andWhere('e.resource_id = :resourceId', { resourceId: opts.resourceId });
  }
  if (opts.actorId) {
    qb.andWhere('e.actor_id = :actorId', { actorId: opts.actorId });
  }
  if (opts.action) {
    qb.andWhere('e.action = :action', { action: opts.action });
  }
  return qb.getManyAndCount();
}
