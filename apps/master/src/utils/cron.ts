export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseNumber(token: string, min: number, max: number, label: string): number {
  if (!/^\d+$/.test(token)) throw new Error(`${label} 字段包含无效值「${token}」`);
  const value = Number(token);
  if (value < min || value > max) throw new Error(`${label} 字段取值必须在 ${min}–${max} 之间`);
  return value;
}

function parseField(field: string, min: number, max: number, label: string, normalize?: (value: number) => number): Set<number> {
  const result = new Set<number>();
  if (field === '') throw new Error(`${label} 字段不能为空`);
  for (const part of field.split(',')) {
    if (part === '') throw new Error(`${label} 字段格式无效`);
    const [rangePart, stepPart, extra] = part.split('/');
    if (extra !== undefined || rangePart === undefined) throw new Error(`${label} 字段格式无效`);
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) throw new Error(`${label} 字段步长无效`);
      step = Number(stepPart);
      if (step < 1 || step > max - min + 1) throw new Error(`${label} 字段步长无效`);
    }
    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const [left, right, more] = rangePart.split('-');
      if (more !== undefined || left === undefined || right === undefined) throw new Error(`${label} 字段范围无效`);
      start = parseNumber(left, min, max, label);
      end = parseNumber(right, min, max, label);
      if (start > end) throw new Error(`${label} 字段范围起始值不能大于结束值`);
    } else {
      start = parseNumber(rangePart, min, max, label);
      end = stepPart === undefined ? start : max;
    }
    for (let value = start; value <= end; value += step) {
      result.add(normalize ? normalize(value) : value);
    }
  }
  if (result.size === 0) throw new Error(`${label} 字段不能为空`);
  return result;
}

export function parseCron(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Cron 表达式需要 5 个字段：分 时 日 月 周');
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  return {
    minutes: parseField(minute, 0, 59, '分钟'),
    hours: parseField(hour, 0, 23, '小时'),
    daysOfMonth: parseField(dom, 1, 31, '日期'),
    months: parseField(month, 1, 12, '月份'),
    daysOfWeek: parseField(dow, 0, 7, '星期', (value) => (value === 7 ? 0 : value)),
    domWildcard: dom === '*',
    dowWildcard: dow === '*',
  };
}

function dayMatches(parsed: ParsedCron, date: Date): boolean {
  const domMatch = parsed.daysOfMonth.has(date.getDate());
  const dowMatch = parsed.daysOfWeek.has(date.getDay());
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

// Returns the next matching local-time minute strictly after `from`.
export function nextCron(expression: string, from: Date | number = Date.now()): number {
  const parsed = parseCron(expression);
  const date = new Date(typeof from === 'number' ? from : from.getTime());
  if (Number.isNaN(date.getTime())) throw new Error('起始时间无效');
  date.setSeconds(0, 0);
  date.setMinutes(date.getMinutes() + 1);
  const limit = 366 * 5 * 24 * 60;
  for (let step = 0; step < limit; step += 1) {
    if (
      parsed.months.has(date.getMonth() + 1) &&
      dayMatches(parsed, date) &&
      parsed.hours.has(date.getHours()) &&
      parsed.minutes.has(date.getMinutes())
    ) {
      return date.getTime();
    }
    date.setMinutes(date.getMinutes() + 1);
  }
  throw new Error('无法计算下次执行时间，请检查日期与月份组合');
}
