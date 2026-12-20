import type { ZodType } from 'zod';
import { AppError } from '../errors.js';

export function parseWith<T>(schema: ZodType<T>, data: unknown, message = '请求参数无效'): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new AppError(400, 'validation_error', message);
  return parsed.data;
}

export function parseQuery<T>(schema: ZodType<T>, query: unknown, message = '查询参数无效'): T {
  return parseWith(schema, query && typeof query === 'object' ? query : {}, message);
}
