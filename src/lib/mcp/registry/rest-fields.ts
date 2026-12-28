import { z } from 'zod';
import { DATABASE_INT_MAX } from '@/lib/ids';

export const positiveIdParam = (message: string) =>
  z
    .string(message)
    .regex(/^\d+$/, message)
    .transform(Number)
    .pipe(z.int(message).positive(message).max(DATABASE_INT_MAX, message));
