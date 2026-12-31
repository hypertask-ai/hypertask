import { TimeService } from '../lib/services/time.service';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { TOOL_METADATA } from '../config/tool-metadata';
import { getTimeBaseSchema, TIME_ACTION_SCHEMAS, TimeActionInputSchema, type TimeInput } from '../validations/time.validation';

const TimeBaseSchema = getTimeBaseSchema();

export const timeTool = {
  name: TOOL_METADATA.TIME.name,
  description: TOOL_METADATA.TIME.description,
  parameters: TimeBaseSchema,
  actionParameters: TIME_ACTION_SCHEMAS,
  execute: async (args: unknown, context: any, invocation?: McpInvocationIdentity) => {
    const input = TimeActionInputSchema.parse(args);

    switch (input.action) {
      case 'start':
        return executeWithService(
          context,
          TimeService,
          (service, actionInput) => service.start(actionInput, invocation),
          { task: input.task! }
        );
      case 'stop':
        return executeWithService(
          context,
          TimeService,
          (service, actionInput) => service.stop(actionInput),
          { task: input.task! }
        );
      case 'status':
        return executeWithService(
          context,
          TimeService,
          (service, actionInput) => service.status(actionInput),
          { task: input.task! }
        );
      case 'log':
        return executeWithService(
          context,
          TimeService,
          (service, actionInput) => service.log(actionInput, invocation),
          {
            task: input.task!,
            minutes: input.minutes!,
            note: input.note,
            date: input.date,
            timezone_offset_minutes: input.timezone_offset_minutes,
          }
        );
      case 'running':
        return executeWithService(
          context,
          TimeService,
          (service) => service.running(),
          undefined
        );
      case 'report': {
        const reportInput: Omit<TimeInput, 'action' | 'minutes'> = {
          board: input.board,
          task: input.task,
          user: input.user,
          team: input.team,
          from: input.from,
          to: input.to,
          running: input.running,
        };
        return executeWithService(
          context,
          TimeService,
          (service, actionInput) => service.report(actionInput),
          reportInput
        );
      }
    }
  },
};
