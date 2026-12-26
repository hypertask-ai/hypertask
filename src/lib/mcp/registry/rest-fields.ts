import { z } from 'zod';

export const positiveIdParam = (message: string) =>
  z
    .string(message)
    .regex(/^\d+$/, message)
    .transform(Number)
    .pipe(z.int(message).positive(message));
