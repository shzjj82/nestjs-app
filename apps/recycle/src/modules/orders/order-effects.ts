import { optionalString, requiredString, rpcFail } from '@app/common';
import { EntityManager } from 'typeorm';
import { Actor, AuditResult, OrderStatus } from '../../domain';
import {
  RecycleAuditReportEntity,
  RecycleOrderEntity,
  RecycleOrderEventEntity,
} from '../../entities';
import { OrderAction } from '../policy/transitions';

export interface WxTransferResult {
  mchId: string;
  appId: string;
  outBillNo: string;
  transferBillNo: string | null;
  state: string;
  packageInfo: string | null;
  failReason: string | null;
}

function readStringArray(value: unknown, max = 20): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === 'string')
    .slice(0, max);
}

function readAuditItems(
  value: unknown,
): Array<{ name: string; pass: boolean; note?: string }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => {
    const row = (entry ?? {}) as Record<string, unknown>;
    return {
      name: typeof row.name === 'string' ? row.name : '',
      pass: row.pass === true,
      note: optionalString(row.note),
    };
  });
}

/** 动作带来的业务字段变更；状态本身由策略引擎决定，这里不碰 */
export function buildOrderPatch(
  action: OrderAction,
  order: RecycleOrderEntity,
  payload: Record<string, unknown>,
  actor: Actor,
): Partial<RecycleOrderEntity> {
  switch (action) {
    case 'submit':
      return {
        logisticsNo: requiredString(payload.logisticsNo, 'logisticsNo'),
        logisticsCompany: optionalString(payload.logisticsCompany) ?? null,
        screenshots: readStringArray(payload.screenshots),
      };
    case 'receive':
      return order.assignedAgentId ? {} : { assignedAgentId: actor.userId };
    case 'evaluate':
      return {
        bOfferPrice: Number(payload.price),
        bEvalNote: optionalString(payload.note) ?? null,
        internalNote: optionalString(payload.internalNote) ?? null,
      };
    case 'reject_inspect':
      return { bEvalNote: optionalString(payload.note) ?? null };
    case 'negotiate':
      return { negotiatePrice: Number(payload.price) };
    case 'accept':
      return { finalPrice: order.bOfferPrice };
    case 'transfer': {
      const wx = payload._wxTransfer as WxTransferResult | undefined;
      if (!wx) {
        rpcFail(500, '缺少微信转账结果');
      }
      return {
        transferBillNo: wx.outBillNo,
        transferWxBillNo: wx.transferBillNo,
        transferPackageInfo: wx.packageInfo,
        transferState: wx.state,
        paidAt: wx.state === 'SUCCESS' ? new Date() : null,
      };
    }
    case 'sync_transfer': {
      const wx = payload._wxTransfer as WxTransferResult | undefined;
      return {
        transferState: wx?.state ?? 'SUCCESS',
        transferWxBillNo: wx?.transferBillNo ?? order.transferWxBillNo,
        transferPackageInfo: null,
        paidAt: new Date(),
      };
    }
    case 'return':
      return {
        returnLogisticsNo: requiredString(
          payload.returnLogisticsNo,
          'returnLogisticsNo',
        ),
      };
    case 'decide': {
      const decision = optionalString(payload.decision);
      if (decision === 'accept') {
        return {
          bOfferPrice: order.negotiatePrice,
          finalPrice: order.negotiatePrice,
          negotiatePrice: null,
        };
      }
      if (decision === 'reprice') {
        return { bOfferPrice: Number(payload.price), negotiatePrice: null };
      }
      return { negotiatePrice: null };
    }
    default:
      return {};
  }
}

export async function persistOrderSideEffects(
  manager: import('typeorm').EntityManager,
  order: RecycleOrderEntity,
  action: OrderAction,
  payload: Record<string, unknown>,
) {
  if (action === 'evaluate') {
    const price = Number(payload.price);
    await manager.upsert(
      RecycleAuditReportEntity,
      {
        orderId: order.id,
        result:
          price >= order.estimatePrice
            ? AuditResult.APPROVED
            : AuditResult.PRICE_CHANGE,
        items: readAuditItems(payload.items),
        note: optionalString(payload.note) ?? null,
        internalNote: optionalString(payload.internalNote) ?? null,
        suggestedPrice: price,
        photos: readStringArray(payload.photos),
      },
      ['orderId'],
    );
    return;
  }
  if (action === 'reject_inspect') {
    await manager.upsert(
      RecycleAuditReportEntity,
      {
        orderId: order.id,
        result: AuditResult.REJECTED,
        items: [],
        note: optionalString(payload.note) ?? null,
        internalNote: null,
        suggestedPrice: null,
        photos: readStringArray(payload.photos),
      },
      ['orderId'],
    );
  }
}

export async function writeOrderEvent(
  manager: import('typeorm').EntityManager,
  order: RecycleOrderEntity,
  action: string,
  actor: Actor | null,
  from: OrderStatus | null,
  to: OrderStatus,
  title: string,
  note: string | null,
  payload: Record<string, unknown>,
) {
  await manager.save(
    RecycleOrderEventEntity,
    manager.create(RecycleOrderEventEntity, {
      orderId: order.id,
      bizCode: order.bizCode,
      action,
      fromStatus: from,
      toStatus: to,
      actorId: actor?.userId ?? null,
      actorRoles: actor?.roles ?? [],
      title,
      note,
      payload,
    }),
  );
}

/** 按当前版本号更新。版本已被别人改过时返回 false。 */
export async function updateOrderIfCurrent(
  manager: EntityManager,
  locked: RecycleOrderEntity,
  patch: Partial<RecycleOrderEntity>,
  status: OrderStatus,
): Promise<boolean> {
  const result = await manager
    .createQueryBuilder()
    .update(RecycleOrderEntity)
    .set({
      ...patch,
      status,
      version: locked.version + 1,
      updatedAt: () => 'CURRENT_TIMESTAMP',
    })
    .where('id = :id', { id: locked.id })
    .andWhere('version = :version', { version: locked.version })
    .execute();
  return (result.affected ?? 0) > 0;
}
