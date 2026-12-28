import { verifyTaskAttachmentLinks } from "@/lib/storage/verifyTaskAttachmentLinks";
import { isPlanLimitReachedError } from '@/lib/planLimits';
import { RefusalError } from '@/lib/api/refusal';
import { taskWriteAccessWhere } from '@/utils/controllers/projects/getAllIncludes';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  AttachmentBatchError,
  AttachmentPersistenceUncertainError,
  storeAttachmentBatch,
  type AttachmentBatchDependencies,
  type StoredAttachmentResult,
  type UploadedAttachmentSpec,
} from './storeBatch';
import { persistAttachmentRows } from './persistBatch';
import {
  withAttachmentTargetLock,
  type AttachmentTargetLock,
} from './targetLock';
import type { ValidatedFileSpec } from './validateBody';
import type { CommentId, TaskId } from "@/lib/ids";

const ATTACHMENT_TRANSACTION_TIMEOUT_MS = 10_000;

type AttachmentTransactionClient = Pick<
  Prisma.TransactionClient,
  'attachment' | 'description' | 'comment' | 'task' | '$queryRaw'
>;

interface LockingPrismaClient {
  $transaction<T>(
    callback: (tx: AttachmentTransactionClient) => Promise<T>,
    options: { timeout: number }
  ): Promise<T>;
}

async function authorizeAttachmentTarget(
  tx: AttachmentTransactionClient,
  target: Parameters<typeof persistAttachmentRows>[2],
): Promise<void> {
  if (target.teamScope == null) return;
  await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${target.taskId} FOR UPDATE`;
  if (target.userId == null || !await tx.task.findFirst({
    where: { id: target.taskId, project: taskWriteAccessWhere(target.userId, target.agentId, target.teamScope) },
    select: { id: true },
  })) throw new AttachmentBatchError('Task not found or access denied', 404, false);
}

async function persistOrReconcile(
  db: LockingPrismaClient,
  uploads: UploadedAttachmentSpec[],
  persistenceTarget: Parameters<typeof persistAttachmentRows>[2],
  signal: AbortSignal
): Promise<StoredAttachmentResult[]> {
  const transactionLockId = createHash('sha256')
    .update(
      `${persistenceTarget.taskId}:${persistenceTarget.commentId ?? ''}:${persistenceTarget.descriptionId ?? ''}`
    )
    .digest()
    .readBigInt64BE(0);
  try {
    if (signal.aborted) throw new AttachmentPersistenceUncertainError();
    const stored = await db.$transaction(
      async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(${transactionLockId})::text AS lock_result`
        );
        if (persistenceTarget.planLimitContext) {
          await verifyTaskAttachmentLinks(tx, uploads.map((upload) => upload.url), {
            taskId: persistenceTarget.taskId as TaskId,
            newlyUploadedSources: uploads.map((upload) => upload.url),
            ...(persistenceTarget.commentId !== null ? { commentId: persistenceTarget.commentId as CommentId } : {}),
          }, persistenceTarget.planLimitContext);
        }
        await authorizeAttachmentTarget(tx, persistenceTarget);
        return persistAttachmentRows(tx, uploads, persistenceTarget);
      },
      { timeout: ATTACHMENT_TRANSACTION_TIMEOUT_MS }
    );
    if (signal.aborted) throw new AttachmentPersistenceUncertainError();
    return stored;
  } catch (persistenceError) {
    if (isPlanLimitReachedError(persistenceError)) throw persistenceError;
    if (persistenceError instanceof AttachmentBatchError && persistenceError.status === 404) throw persistenceError;
    let committed: StoredAttachmentResult[];
    try {
      if (signal.aborted) throw new AttachmentPersistenceUncertainError();
      committed = await db.$transaction(
        async (tx) => {
          await authorizeAttachmentTarget(tx, persistenceTarget);
          return tx.attachment.findMany({
            where: {
              taskId: persistenceTarget.taskId,
              commentId: persistenceTarget.commentId,
              descriptionId: persistenceTarget.descriptionId,
              fileSource: { in: uploads.map(({ url }) => url) },
            },
            select: {
              id: true,
              fileName: true,
              fileType: true,
              fileSource: true,
            },
          });
        },
        { timeout: ATTACHMENT_TRANSACTION_TIMEOUT_MS }
      );
      if (signal.aborted) throw new AttachmentPersistenceUncertainError();
    } catch (error) {
      if (error instanceof AttachmentBatchError && error.status === 404) throw error;
      throw new AttachmentPersistenceUncertainError();
    }

    const bySource = new Map(committed.map((row) => [row.fileSource, row]));
    const reconciled = uploads.map(({ url }) => bySource.get(url));
    if (reconciled.every((row): row is StoredAttachmentResult => row !== undefined)) {
      return persistenceTarget.inlineImages
        ? db.$transaction(async (tx) => { await authorizeAttachmentTarget(tx, persistenceTarget); return persistAttachmentRows(tx, uploads, persistenceTarget); }, { timeout: ATTACHMENT_TRANSACTION_TIMEOUT_MS })
        : reconciled;
    }
    if (committed.length === 0) throw persistenceError;
    throw new AttachmentPersistenceUncertainError();
  }
}

type LockedBatchDependencies = Partial<AttachmentBatchDependencies> & {
  withTargetLock?: AttachmentTargetLock;
};

export async function storeAttachmentBatchWithTargetLock(
  db: LockingPrismaClient,
  files: ValidatedFileSpec[],
  target: { taskId: TaskId | number; targetKey: string },
  persistenceTarget: Parameters<typeof persistAttachmentRows>[2],
  dependencyOverrides: LockedBatchDependencies = {}
) {
  const {
    withTargetLock = withAttachmentTargetLock,
    ...batchDependencies
  } = dependencyOverrides;
  const lockKey = `mcp-attachment:${target.taskId}:${target.targetKey}`;

  try {
    return await withTargetLock(lockKey, (assertHeld = () => {}) =>
      storeAttachmentBatch(
        files,
        target,
        (uploads, signal) =>
          persistOrReconcile(db, uploads, persistenceTarget, signal),
        { ...batchDependencies, assertOwnership: assertHeld }
      )
    );
  } catch (error) {
    if (isPlanLimitReachedError(error) || error instanceof RefusalError || error instanceof AttachmentBatchError) throw error;
    throw new AttachmentBatchError('Attachment storage is temporarily unavailable', 503, true);
  }
}
