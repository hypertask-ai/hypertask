import { TOOL_METADATA } from '../config/tool-metadata';
import { ReportService } from '../lib/services/report.service';
import { executeWithService } from '../utils/executeWithService';
import type { McpInvocationIdentity } from '../utils/invocation-idempotency';
import { getReportCrudBaseSchema } from '../validations/report.validation';

export const reportTool = {
  name: TOOL_METADATA.REPORT_CRUD.name,
  description: TOOL_METADATA.REPORT_CRUD.description,
  parameters: getReportCrudBaseSchema(),
  actionParameters: { list: getReportCrudBaseSchema().pick({ action: true, project_id: true }) },
  execute: async (
    args: unknown,
    context: unknown,
    invocation?: McpInvocationIdentity
  ) => {
    const validatedInput = args;
    return executeWithService(
      context,
      ReportService,
      (service) => service.manageReport(validatedInput, invocation),
      validatedInput
    );
  },
};
