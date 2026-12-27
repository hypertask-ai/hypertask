import crypto from 'crypto';
import { RefusalError } from '@/lib/api/refusalError';
import type { AgentId, UserId } from '@/lib/ids';

const RUN_KEY_MAX_LENGTH = 128;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const DERIVED_KEY_PREFIX = 'mcp-script-run-';
const BINDING_TTL_SECONDS = 86_400;
const DEFAULT_MAX_BINDINGS = 5_000;

export class ScriptRunKeyError extends RefusalError {
  readonly code = 'invalid_field';
  readonly status = 400;

  constructor(message: string) {
    super({ status: 400, reason: 'invalid_field', field: 'run_key', message });
    this.name = 'ScriptRunKeyError';
  }
}

export class ScriptRunKeyConflictError extends RefusalError {
  readonly code = 'run_key_script_mismatch';
  readonly status = 409;

  constructor() {
    super({
      status: 409,
      reason: 'run_key_script_mismatch',
      message: 'This run_key was already used with a different script. Resend the original script, or use a new run_key.',
    });
    this.name = 'ScriptRunKeyConflictError';
  }
}

export interface ScriptRunScope {
  userId: UserId;
  agentId: AgentId | null;
}

export interface ScriptRunKeyStore {
  bindIfAbsent(bindingKey: string, scriptHash: string, ttlSeconds: number): Promise<string>;
}

export interface ScriptCallIdentity {
  runKey: string;
  scriptHash: string;
  callIndex: number;
  tool: string;
  action: string;
  inputHash: string;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function normalizeScriptRunKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new ScriptRunKeyError('run_key must be a string');

  const runKey = raw.trim();
  if (runKey === '') {
    throw new ScriptRunKeyError('run_key must not be blank. Leave it out or give it a unique value.');
  }
  if (runKey.length > RUN_KEY_MAX_LENGTH) {
    throw new ScriptRunKeyError(`run_key must be at most ${RUN_KEY_MAX_LENGTH} characters`);
  }
  if (!PRINTABLE_ASCII.test(runKey)) {
    throw new ScriptRunKeyError('run_key must use only printable ASCII characters');
  }
  return runKey;
}

export function hashCodeModeScript(code: string): string {
  return sha256(code.replace(/\r\n?/g, '\n').trim());
}

export function deriveScriptCallIdempotencyKey(call: ScriptCallIdentity): string {
  if (!Number.isSafeInteger(call.callIndex) || call.callIndex < 0) {
    throw new RangeError('callIndex must be a non-negative integer');
  }
  const { runKey, scriptHash, callIndex, tool, action, inputHash } = call;
  return `${DERIVED_KEY_PREFIX}${sha256(JSON.stringify([runKey, scriptHash, callIndex, tool, action, inputHash]))}`;
}

export class MemoryScriptRunKeyStore implements ScriptRunKeyStore {
  private readonly bindings = new Map<string, { scriptHash: string; expiresAt: number }>();

  constructor(
    private readonly maxBindings: number = DEFAULT_MAX_BINDINGS,
    private readonly now: () => number = Date.now
  ) {}

  get size(): number {
    return this.bindings.size;
  }

  async bindIfAbsent(bindingKey: string, scriptHash: string, ttlSeconds: number): Promise<string> {
    const existing = this.bindings.get(bindingKey);
    if (existing && existing.expiresAt > this.now()) return existing.scriptHash;

    this.bindings.delete(bindingKey);
    this.bindings.set(bindingKey, { scriptHash, expiresAt: this.now() + ttlSeconds * 1000 });
    for (const oldest of this.bindings.keys()) {
      if (this.bindings.size <= this.maxBindings) break;
      this.bindings.delete(oldest);
    }
    return scriptHash;
  }
}

export class ScriptRunKeyLedger {
  constructor(private readonly store: ScriptRunKeyStore = new MemoryScriptRunKeyStore()) {}

  async bind(scope: ScriptRunScope, runKey: string, scriptHash: string): Promise<void> {
    const bindingKey = sha256(JSON.stringify([scope.userId, scope.agentId, runKey]));
    const boundHash = await this.store.bindIfAbsent(bindingKey, scriptHash, BINDING_TTL_SECONDS);
    if (boundHash !== scriptHash) throw new ScriptRunKeyConflictError();
  }
}
