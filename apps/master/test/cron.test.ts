import { describe, expect, it } from 'vitest';
import { nextCron, parseCron } from '../src/utils/cron.js';

describe('cron parser', () => {
  it('computes the next run for common schedules in local time', () => {
    const from = new Date(2026, 0, 15, 10, 17, 30, 900).getTime();
    expect(new Date(nextCron('*/5 * * * *', from)).getMinutes()).toBe(20);
    expect(new Date(nextCron('*/5 * * * *', new Date(2026, 0, 15, 10, 20, 0, 0).getTime())).getMinutes()).toBe(25);

    const daily = new Date(nextCron('30 3 * * *', from));
    expect([daily.getDate(), daily.getHours(), daily.getMinutes()]).toEqual([16, 3, 30]);

    const weekdays = new Date(nextCron('0 9 * * 1-5', new Date(2026, 0, 16, 10, 0).getTime()));
    expect(weekdays.getDay()).toBe(1);
    expect([weekdays.getDate(), weekdays.getHours(), weekdays.getMinutes()]).toEqual([19, 9, 0]);

    const sundayAsSeven = new Date(nextCron('0 8 * * 7', from));
    expect(sundayAsSeven.getDay()).toBe(0);
    expect([sundayAsSeven.getDate(), sundayAsSeven.getHours()]).toEqual([18, 8]);

    const monthEnd = new Date(nextCron('15 2 1 * *', from));
    expect([monthEnd.getMonth(), monthEnd.getDate(), monthEnd.getHours(), monthEnd.getMinutes()]).toEqual([1, 1, 2, 15]);
  });

  it('supports lists, ranges and steps and applies Vixie day OR semantics', () => {
    expect([...parseCron('1,15,30-32 0 */2 * *').minutes]).toEqual([1, 15, 30, 31, 32]);
    // Both day-of-month and day-of-week restricted: either matching day triggers.
    const from = new Date(2026, 0, 15, 12, 0).getTime(); // Thursday Jan 15 2026
    const friday = new Date(nextCron('0 0 15 * 5', from));
    expect([friday.getDate(), friday.getDay()]).toEqual([16, 5]);
  });

  it('rejects malformed or impossible expressions', () => {
    expect(() => parseCron('* * * *')).toThrow();
    expect(() => parseCron('60 * * * *')).toThrow();
    expect(() => parseCron('* 24 * * *')).toThrow();
    expect(() => parseCron('*/0 * * * *')).toThrow();
    expect(() => parseCron('5-1 * * * *')).toThrow();
    expect(() => parseCron('* * * * 8')).toThrow();
    expect(() => parseCron('a * * * *')).toThrow();
  });
});
