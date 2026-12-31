import { z } from 'zod';
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id';

const taskReferenceSchema = z.string().trim().min(1).describe('task id, unique index, or ticket id');

const MINUTES_MESSAGE = 'minutes must be an integer from 1 to 1440';
const minutesSchema = z.number(MINUTES_MESSAGE).int(MINUTES_MESSAGE).min(1, MINUTES_MESSAGE).max(1440, MINUTES_MESSAGE);

const timeActionSchema = z.enum(['start', 'stop', 'status', 'running', 'report', 'log']);

export const timeRequestSchema = z
  .object({
    action: timeActionSchema,
    task: z.string().optional().describe('task id, unique index, or ticket id (required for start/stop/status/log)'),
    minutes: minutesSchema.optional().describe('minutes to log, 1–1440 (required for action=log)'),
    note: z.string('note must be a string or null').nullable().optional().describe('log note; trimmed to 500 characters'),
    date: z.string('date must be a YYYY-MM-DD string').optional().describe('logged day in YYYY-MM-DD format; omitted means today'),
    timezone_offset_minutes: z.number().int().min(-840).max(840).optional()
      .describe('minutes west of UTC for local noon on date (JavaScript getTimezoneOffset)'),
    board: z.union([z.string(), z.number()]).optional(),
    user: z.string().optional().describe('numeric user id or "me"'),
    from: z.string().optional(),
    to: z.string().optional(),
    running: z.boolean().optional(),
    team: z.string().optional().describe('team id (UUID)'),
  })
  .strict();

const namedTaskSchema = z
  .string({ error: ({ input }) => (input === undefined ? 'task_identifier is required' : 'task_identifier must be a string such as HTPR-1234') })
  .trim()
  .min(1, 'task_identifier is required');

const namedBoardSchema = z.union([z.string(), z.number()]).superRefine((value, ctx) => {
  const parsed = parsePositiveInt32(String(value), 'project_id');
  if (!parsed.ok) ctx.addIssue({ code: 'custom', message: parsed.message });
});

export const timeActionRequestSchemas = {
  start: z.strictObject({ action: z.literal('start'), task: namedTaskSchema }),
  stop: z.strictObject({ action: z.literal('stop'), task: namedTaskSchema }),
  status: z.strictObject({ action: z.literal('status'), task: namedTaskSchema }),
  running: z.strictObject({ action: z.literal('running') }),
  report: z.strictObject({ action: z.literal('report'), board: namedBoardSchema.optional(), task: namedTaskSchema.optional(), user: z.string().optional(), team: z.string().optional(), from: z.string().optional(), to: z.string().optional(), running: z.boolean().optional() }),
  log: z.strictObject({ action: z.literal('log'), task: namedTaskSchema, minutes: minutesSchema, note: z.string('note must be a string or null').nullable().optional(), date: z.string('date must be a YYYY-MM-DD string').optional(), timezone_offset_minutes: z.number().int().min(-840).max(840).optional() }),
};

const { start, stop, status, running, report, log } = timeActionRequestSchemas;
export const timeActionRequestSchema = z.discriminatedUnion('action', [start, stop, status, running, report, log]);

type TimeField = keyof typeof timeRequestSchema.shape;

export const timeTaskRequestSchema = z.object({ task: taskReferenceSchema }).strict();

export const timeTaskRestRequestSchema = z.looseObject(timeTaskRequestSchema.shape);

const timeLogRestRequestSchema = z.looseObject({
  task: taskReferenceSchema,
  minutes: minutesSchema,
  date: timeRequestSchema.shape.date,
  note: timeRequestSchema.shape.note,
  timezone_offset_minutes: timeRequestSchema.shape.timezone_offset_minutes.catch(undefined),
} satisfies Partial<Record<TimeField, z.ZodType>>);

const isoMomentSchema = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]);
const RUNNING_VALUES = new Map([['true', true], ['1', true], ['false', false], ['0', false]]);

const refusableParam = <T>(parse: (value: string) => { value: T } | { message: string }) =>
  z.string().trim().transform((value, ctx): T | undefined => {
    const parsed = parse(value);
    if ('value' in parsed) return parsed.value;
    ctx.addIssue({ code: 'custom', message: parsed.message });
    return z.NEVER;
  }).optional();

function parseId(name: string, value: string) {
  const parsed = parsePositiveInt32(value, name);
  return parsed.ok ? { value: parsed.value ?? undefined } : { message: parsed.message };
}

const dateParam = (name: string) => refusableParam((value) =>
  isoMomentSchema.safeParse(value).success
    ? { value: new Date(value) }
    : { message: `${name} must be an ISO date (YYYY-MM-DD) or ISO 8601 datetime` });

const textParam = z.string().trim().transform((value) => value || undefined).optional();

const teamIdSchema = z.guid();
const teamParam = refusableParam((value) =>
  teamIdSchema.safeParse(value).success ? { value } : { message: 'team must be a team ID (UUID)' });

const timeReportRestRequestSchema = z.object({
  board: refusableParam((value) => parseId('board', value)),
  task: textParam,
  user: refusableParam<number | 'me' | undefined>((value) => (value === 'me' ? { value } : parseId('user', value))),
  from: dateParam('from'),
  to: dateParam('to'),
  running: refusableParam((value) => {
    const running = RUNNING_VALUES.get(value.toLowerCase());
    return running === undefined ? { message: 'running must be true or false' } : { value: running };
  }),
  team: teamParam,
} satisfies Record<Exclude<TimeField, 'action' | keyof typeof timeLogRestRequestSchema.shape> | 'task' | 'team', z.ZodType>)
  .refine(({ from, to }) => !(from instanceof Date && to instanceof Date) || from <= to, {
    path: ['from'],
    message: 'from must be on or before to',
  });

const timeReportQueryAliases: Readonly<Record<string, string>> = {
  project_id: 'board',
  projectId: 'board',
  project: 'board',
  board_id: 'board',
  boardId: 'board',
  ticket: 'task',
  ticket_number: 'task',
  task_id: 'task',
  user_id: 'user',
};

const timestampSchema = z.iso.datetime();

const timeEntrySchema = z.looseObject({
  id: z.number(),
  taskId: z.number(),
  userId: z.number(),
  note: z.string().nullable(),
  startedAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
  pausedAt: timestampSchema.nullable(),
});

const timeEntryResponseSchema = z.object({ success: z.literal(true), entry: timeEntrySchema });

const timeStopResponseSchema = timeEntryResponseSchema.extend({ entry: timeEntrySchema.nullable() });

const timeStatusResponseSchema = z.object({
  success: z.literal(true),
  summary: z.object({
    enabled: z.boolean(),
    runningEntry: timeEntrySchema.nullable(),
    activeRunningEntryCount: z.number(),
    myTotalSeconds: z.number(),
    taskTotalSeconds: z.number(),
    otherEntriesSeconds: z.number(),
  }),
});

const timeRunningResponseSchema = z.object({
  success: z.literal(true),
  timers: z.array(z.object({
    id: z.number(),
    startedAt: timestampSchema,
    pausedAt: timestampSchema.nullable(),
    elapsedSeconds: z.number(),
    task: z.object({
      id: z.number(),
      title: z.string(),
      ticketId: z.string(),
      uniqueIndex: z.number(),
      projectId: z.number(),
    }),
  })),
});

const timeReportResponseSchema = z.object({
  success: z.literal(true),
  entries: z.array(timeEntrySchema.extend({
    userName: z.string(),
    task: z.object({
      uniqueIndex: z.number(),
      ticketNumber: z.string().nullable(),
      title: z.string(),
      projectId: z.number(),
      projectName: z.string(),
    }),
    createdAt: timestampSchema,
    seconds: z.number(),
    canManage: z.boolean(),
  })),
});

const timeTaskOperation = {
  method: 'POST',
  request: timeTaskRequestSchema,
  restRequest: timeTaskRestRequestSchema,
} as const;

export const timeOperations = {
  start: { ...timeTaskOperation, path: '/api/mcp/time/start', response: timeEntryResponseSchema },
  stop: { ...timeTaskOperation, path: '/api/mcp/time/stop', response: timeStopResponseSchema },
  pause: { ...timeTaskOperation, path: '/api/mcp/time/pause', response: timeEntryResponseSchema },
  resume: { ...timeTaskOperation, path: '/api/mcp/time/resume', response: timeEntryResponseSchema },
  status: { ...timeTaskOperation, path: '/api/mcp/time/status', response: timeStatusResponseSchema },
  log: {
    method: 'POST',
    path: '/api/mcp/time/log',
    request: timeRequestSchema,
    restRequest: timeLogRestRequestSchema,
    response: timeEntryResponseSchema,
  },
  running: { method: 'GET', path: '/api/mcp/time/running', request: timeRequestSchema, response: timeRunningResponseSchema },
  report: {
    method: 'GET',
    path: '/api/mcp/time/report',
    request: timeRequestSchema,
    restRequest: timeReportRestRequestSchema,
    queryKeys: Object.keys(timeReportRestRequestSchema.shape),
    queryAliases: timeReportQueryAliases,
    response: timeReportResponseSchema,
  },
} as const;
