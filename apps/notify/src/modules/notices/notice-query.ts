import { Repository, SelectQueryBuilder } from 'typeorm';
import { NoticeEntity } from './entity/notice.entity';

const STILL_VISIBLE = '(notice.expiresAt IS NULL OR notice.expiresAt > NOW())';

/** 当前用户还能看到的通知：未过期。 */
export function visibleNotices(
  notices: Repository<NoticeEntity>,
  bizCode: string,
  userId: string,
): SelectQueryBuilder<NoticeEntity> {
  return notices
    .createQueryBuilder('notice')
    .where('notice.bizCode = :bizCode', { bizCode })
    .andWhere('notice.userId = :userId', { userId })
    .andWhere(STILL_VISIBLE);
}

export async function listVisibleNotices(
  notices: Repository<NoticeEntity>,
  opts: { bizCode: string; userId: string; unread: boolean; skip: number; take: number },
): Promise<[NoticeEntity[], number]> {
  const qb = visibleNotices(notices, opts.bizCode, opts.userId);
  if (opts.unread) {
    qb.andWhere('notice.readAt IS NULL');
  }
  return qb.orderBy('notice.createdAt', 'DESC').skip(opts.skip).take(opts.take).getManyAndCount();
}

export async function countUnreadNotices(
  notices: Repository<NoticeEntity>,
  bizCode: string,
  userId: string,
): Promise<number> {
  return visibleNotices(notices, bizCode, userId).andWhere('notice.readAt IS NULL').getCount();
}

/** 把还能看到的未读通知一次标成已读。 */
export async function markVisibleNoticesRead(
  notices: Repository<NoticeEntity>,
  bizCode: string,
  userId: string,
  readAt: Date,
): Promise<number> {
  const result = await notices
    .createQueryBuilder()
    .update(NoticeEntity)
    .set({ readAt })
    .where('bizCode = :bizCode', { bizCode })
    .andWhere('userId = :userId', { userId })
    .andWhere('readAt IS NULL')
    .andWhere('(expiresAt IS NULL OR expiresAt > NOW())')
    .execute();
  return result.affected ?? 0;
}
