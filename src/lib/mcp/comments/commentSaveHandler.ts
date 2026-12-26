import { parseCommentId, type CommentId, type ProjectId, type TaskId } from '@/lib/ids';
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams';
import { NextRequest, NextResponse } from 'next/server';

type Target = { commentId: CommentId; taskId: TaskId; projectId: ProjectId };
type Dependencies<TContext> = {
  mode: 'pin' | 'star';
  checkRateLimit: (request: NextRequest) => Promise<Response | null>;
  validateAuth: (request: NextRequest) => Promise<TContext | null>;
  authorizeWrite: (context: TContext) => Promise<Response | null>;
  findTarget: (context: TContext, commentId: CommentId) => Promise<Target | null>;
  toggle: (context: TContext, target: Target, mode: 'pin' | 'star') => Promise<boolean>;
};

export function createCommentSaveHandler<TContext>(dependencies: Dependencies<TContext>) {
  return async function saveComment(request: NextRequest, props: { params: Promise<{ comment_id: string }> }) {
    const rateLimited = await dependencies.checkRateLimit(request);
    if (rateLimited) return rateLimited;
    const context = await dependencies.validateAuth(request);
    if (!context) return NextResponse.json({ success: false, error: 'Unauthorized. Invalid or missing authentication token.' }, { status: 401 });
    const refusal = await dependencies.authorizeWrite(context);
    if (refusal) return refusal;
    const { comment_id } = await props.params;
    const parsedCommentId = parseCommentId(Number(comment_id));
    if (!parsedCommentId.ok) {
      return NextResponse.json({ success: false, error: 'comment_id must be a positive integer.' }, { status: 400 });
    }
    const commentId = parsedCommentId.value;
    const outOfRange = findIdParamOutOfRange({ comment_id: commentId });
    if (outOfRange) return NextResponse.json({ success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' }, { status: 400 });
    const target = await dependencies.findTarget(context, commentId);
    if (!target) return NextResponse.json({ success: false, error: 'Comment not found or access denied.' }, { status: 404 });
    const active = await dependencies.toggle(context, target, dependencies.mode);
    const state = dependencies.mode === 'pin' ? (active ? 'pinned' : 'unpinned') : (active ? 'starred' : 'unstarred');
    return NextResponse.json({ success: true, state });
  };
}
