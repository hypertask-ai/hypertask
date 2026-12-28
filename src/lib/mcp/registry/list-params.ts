import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';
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

const offsetMessage = `offset must be an integer from 0 to ${DATABASE_INT_MAX}`;

export const strictOffsetParam = z.preprocess(
  blankAsMissing,
  z.string(offsetMessage).trim().regex(/^\d+$/, offsetMessage).transform(Number)
    .pipe(z.int(offsetMessage).max(DATABASE_INT_MAX, offsetMessage)).default(0),
);

export const strictLimitParam = (fallback: number, max: number, ceiling = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(blankAsMissing, positiveIntegerParam('limit').refine((limit) => limit <= ceiling, `limit must be at most ${ceiling}`).optional())
    .transform((limit) => Math.min(limit ?? fallback, max));

export const strictBooleanParam = (name: string) =>
  z.preprocess(
    blankAsMissing,
    z.enum(['true', 'false'], `${name} must be true or false`).transform((value) => value === 'true').optional(),
  );

export const strictSortParam = <const Fields extends readonly string[]>(name: string, fields: Fields) =>
  z.preprocess(blankAsMissing, z.enum(fields, `${name} must be one of ${fields.join(', ')}`).optional());
