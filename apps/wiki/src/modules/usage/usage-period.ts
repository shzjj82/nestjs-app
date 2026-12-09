export type UsagePeriod = 'month' | 'quarter' | 'year';

const SHANGHAI = 'Asia/Shanghai';

export function parseUsagePeriod(value: unknown): UsagePeriod | null {
  if (value === 'month' || value === 'quarter' || value === 'year') return value;
  return null;
}

/** 上海日历上的本月、本季度、本年度。to 是开区间，不含下一档的起点。 */
export function usageWindow(period: UsagePeriod, now: Date): { from: Date; to: Date } {
  const [year, month] = shanghaiYearMonth(now);
  if (period === 'year') {
    return {
      from: shanghaiMonthStart(year, 1),
      to: shanghaiMonthStart(year + 1, 1),
    };
  }
  if (period === 'quarter') {
    const startMonth = Math.floor((month - 1) / 3) * 3 + 1;
    const endMonth = startMonth + 3;
    return {
      from: shanghaiMonthStart(year, startMonth),
      to: shanghaiMonthStart(endMonth > 12 ? year + 1 : year, endMonth > 12 ? endMonth - 12 : endMonth),
    };
  }
  return {
    from: shanghaiMonthStart(year, month),
    to: shanghaiMonthStart(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1),
  };
}

function shanghaiYearMonth(now: Date): [number, number] {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SHANGHAI,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  return [year, month];
}

function shanghaiMonthStart(year: number, month: number): Date {
  const mm = String(month).padStart(2, '0');
  return new Date(`${year}-${mm}-01T00:00:00+08:00`);
}
