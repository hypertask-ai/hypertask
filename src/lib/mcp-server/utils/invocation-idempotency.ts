import crypto from 'crypto';

export {
  MemoryScriptRunKeyStore,
  ScriptRunKeyConflictError,
  ScriptRunKeyError,
  ScriptRunKeyLedger,
  deriveScriptCallIdempotencyKey,
  hashCodeModeScript,
  normalizeScriptRunKey,
} from './script-run-idempotency';
export type { ScriptCallIdentity, ScriptRunKeyStore, ScriptRunScope } from './script-run-idempotency';

export interface McpInvocationIdentity {
  requestId: string;
  clientFingerprint: string;
  sessionId?: string;
}

type IdempotentOperation =
  | 'create_task'
  | 'create_comment'
  | 'create_page'
  | 'create_report'
  | 'create_board'
  | 'create_draft'
  | 'create_decision'
  | 'create_skill'
  | 'create_section'
  | 'create_label'
  | 'create_view'
  | 'create_agent'
  | 'create_account_token'
  | 'start_timer'
  | 'log_time'
  | 'attach_files';

export function idempotencyKeyForInvocation(
  operation: IdempotentOperation,
  invocation?: McpInvocationIdentity,
  requestPayload?: unknown
): string | undefined {
  if (!invocation?.sessionId?.trim() || invocation.requestId.trim() === '') return undefined;

  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        operation,
        clientFingerprint: invocation.clientFingerprint,
        sessionId: invocation.sessionId,
        requestId: invocation.requestId,
        requestPayload,
      })
    )
    .digest('hex');
  return `mcp-invocation-${digest}`;
}

export function idempotencyHeadersForInvocation(
  operation: IdempotentOperation,
  invocation?: McpInvocationIdentity,
  requestPayload?: unknown
): { headers?: { 'Idempotency-Key': string } } {
  const idempotencyKey = idempotencyKeyForInvocation(operation, invocation, requestPayload);
  return idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {};
}
