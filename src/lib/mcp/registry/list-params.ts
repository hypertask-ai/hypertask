import { z } from 'zod';
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams';

export const blankAsMissing = (value: unknown) => value || undefined;

export const databaseIdRange = (name: string) =>
  [
    (id: number) => findIdParamOutOfRange({ [name]: id }) === null,
    { error: () => idOutOfRangeMessage(name) },
  ] as const;

const positiveIntegerParam = (name: string) => {
  const message = `${name} must be a positive integer`;
  return z.string(message).trim().regex(/^\d+$/, message).transform(Number).pipe(z.int(message).positive(message));
};

export const strictIdParam = (name: string) => positiveIntegerParam(name).refine(...databaseIdRange(name));

export const strictLimitParam = (fallback: number, max: number) =>
  z.preprocess(blankAsMissing, positiveIntegerParam('limit').optional())
    .transform((limit) => Math.min(limit ?? fallback, max));

export const strictBooleanParam = (name: string) =>
  z.preprocess(
    blankAsMissing,
    z.enum(['true', 'false'], `${name} must be true or false`).transform((value) => value === 'true').optional(),
  );

export const strictSortParam = <const Fields extends readonly string[]>(name: string, fields: Fields) =>
  z.preprocess(blankAsMissing, z.enum(fields, `${name} must be one of ${fields.join(', ')}`).optional());
