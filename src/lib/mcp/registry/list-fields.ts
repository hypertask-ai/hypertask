import { z } from 'zod';

export const responseObject = <T extends object>() =>
  z.custom<T>((value) => typeof value === 'object' && value !== null);

export function readQueryParams(schema: z.ZodObject<z.ZodRawShape>, searchParams: URLSearchParams) {
  return Object.fromEntries(
    Object.keys(schema.shape).map((name) => [name, searchParams.get(name) ?? undefined]),
  );
}
