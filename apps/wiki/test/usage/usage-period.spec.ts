import { usageWindow } from '../../src/modules/usage/usage-period';

describe('用量时段', () => {
  const winter = new Date('2026-12-09T02:00:00Z');
  const spring = new Date('2026-04-01T00:30:00+08:00');

  it('本月从上海当月 1 日开始，到下月 1 日为止', () => {
    const window = usageWindow('month', winter);
    expect(window.from.toISOString()).toBe('2026-11-30T16:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-12-31T16:00:00.000Z');
  });

  it('本季度按自然季切', () => {
    expect(usageWindow('quarter', winter).from.toISOString()).toBe('2026-09-30T16:00:00.000Z');
    expect(usageWindow('quarter', spring).from.toISOString()).toBe('2026-03-31T16:00:00.000Z');
    expect(usageWindow('quarter', spring).to.toISOString()).toBe('2026-06-30T16:00:00.000Z');
  });

  it('本年度从 1 月 1 日到次年 1 月 1 日', () => {
    const window = usageWindow('year', winter);
    expect(window.from.toISOString()).toBe('2025-12-31T16:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-12-31T16:00:00.000Z');
  });
});
