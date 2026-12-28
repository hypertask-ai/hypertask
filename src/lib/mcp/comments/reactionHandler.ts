import { parseCommentId, type AgentId, type CommentId, type ProjectId, type TaskId, type UserId } from '@/lib/ids';
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams';
import { taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask';
import { NextRequest, NextResponse } from 'next/server';

export type CommentReactionTarget = {
  commentId: CommentId;
  taskId: TaskId;
  projectId: ProjectId;
  creatorId: number | null;
  text: string;
  taskUniqueIndex: number;
};

type CommentReactionRow = {
  id: string;
  createdAt: string;
  emoji: string;
  userId: UserId;
  isAgent?: true;
  agent?: { id?: AgentId; displayName: string };
};

export type CommentReactionResult = {
  changed: boolean;
  reaction: CommentReactionRow | null;
  reactions: CommentReactionRow[];
};

export type CommentReactionDependencies<TContext> = {
  checkRateLimit: (request: NextRequest) => Promise<Response | null>;
  validateAuth: (request: NextRequest) => Promise<TContext | null>;
  authorizeWrite: (context: TContext) => Promise<Response | null>;
  actorUserId: (context: TContext) => UserId;
  findTarget: (context: TContext, commentId: CommentId) => Promise<CommentReactionTarget | null>;
  setReaction: (
    target: CommentReactionTarget,
    userId: UserId,
    emoji: string,
    active: boolean,
    context: TContext
  ) => Promise<CommentReactionResult>;
  afterChange: (
    target: CommentReactionTarget,
    userId: UserId,
    emoji: string,
    active: boolean,
    result: CommentReactionResult,
    context: TContext
  ) => Promise<void>;
};

function validEmoji(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const normalized = value.trim();
  const codePoints = Array.from(normalized);
  return normalized === value &&
    codePoints.length > 0 &&
    codePoints.length <= 8 &&
    !/[\p{Cc}\p{Cs}]/u.test(normalized) &&
    !/[A-Za-z0-9]/.test(normalized);
}

export function createCommentReactionHandler<TContext>(
  dependencies: CommentReactionDependencies<TContext>
) {
  return async function reactToComment(
    request: NextRequest,
    props: { params: Promise<{ comment_id: string }> }
  ) {
    const rateLimited = await dependencies.checkRateLimit(request);
    if (rateLimited) return rateLimited;

    const context = await dependencies.validateAuth(request);
    if (!context) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      );
    }
    const scopeError = await dependencies.authorizeWrite(context);
    if (scopeError) return scopeError;

    const { comment_id: rawCommentId } = await props.params;
    const parsedCommentId = parseCommentId(Number(rawCommentId));
    if (!parsedCommentId.ok) {
      return NextResponse.json(
        { success: false, error: 'comment_id must be a positive integer.', code: 'invalid_field' },
        { status: 400 }
      );
    }

    const commentId = parsedCommentId.value;
    const outOfRange = findIdParamOutOfRange({ comment_id: commentId });
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' },
        { status: 400 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Request body must be valid JSON.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ success: false, error: 'Request body must be an object.' }, { status: 400 });
    }
    const { emoji, active } = body as { emoji?: unknown; active?: unknown };
    if (!validEmoji(emoji)) {
      return NextResponse.json(
        { success: false, error: 'emoji must be 1-8 non-alphanumeric Unicode characters.' },
        { status: 400 }
      );
    }
    if (typeof active !== 'boolean') {
      return NextResponse.json({ success: false, error: 'active must be a boolean.' }, { status: 400 });
    }

    let target;
    try {
      target = await dependencies.findTarget(context, commentId);
    } catch (error) {
      const identifierResponse = taskIdentifierErrorResponse(error);
      if (identifierResponse) return identifierResponse;
      throw error;
    }
    if (!target) {
      return NextResponse.json(
        { success: false, error: 'Comment not found or access denied.' },
        { status: 404 }
      );
    }
    const userId = dependencies.actorUserId(context);
    const result = await dependencies.setReaction(target, userId, emoji, active, context);
    try {
      await dependencies.afterChange(target, userId, emoji, active, result, context);
    } catch (error) {
      console.warn('[comment-reaction] post-commit side effect failed', error);
    }
    return NextResponse.json({ success: true, active, ...result });
  };
}
