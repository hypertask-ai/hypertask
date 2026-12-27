import { NextResponse, type NextRequest } from 'next/server'
import type { z } from 'zod'
import { RefusalError, refusalResponse } from '@/lib/api/refusal'
import { projectIdSchema, type ProjectId } from '@/lib/ids'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { normalizeIdempotencyKey, withIdempotency, type KeepClaim } from './idempotencyStore'

type ResponseBody = Record<string, unknown>

type StoredResponse = {
  projectId: ProjectId | null
  status: number
  body: ResponseBody
}

type IdempotentWrite = {
  request: NextRequest
  operation: string
  ctx: Pick<McpAuthContext, 'user' | 'agentId' | 'teamScope'>
  projectId: z.input<typeof projectIdSchema> | null
  requestBody: unknown
  seal?: (body: ResponseBody) => ResponseBody
  open?: (body: ResponseBody) => ResponseBody
}

class UnsuccessfulResponse extends RefusalError {
  constructor(readonly response: NextResponse) {
    super({ status: 409, reason: 'unsuccessful_response', message: `Handler answered ${response.status}` })
  }
}

export async function withIdempotentResponse(
  { request, operation, ctx, projectId, requestBody, seal, open }: IdempotentWrite,
  producer: (keepClaim: KeepClaim) => Promise<NextResponse>,
): Promise<NextResponse> {
  const producerErrors = new Set<unknown>()

  const runProducer = (keepClaim: KeepClaim) => producer(keepClaim).catch((error: unknown) => {
    producerErrors.add(error)
    throw error
  })

  const produceStored = async (keepClaim: KeepClaim): Promise<StoredResponse> => {
    const response = await runProducer(keepClaim)
    if (response.status >= 500) keepClaim()
    if (!response.ok) throw new UnsuccessfulResponse(response)
    keepClaim()
    const body: ResponseBody = await response.json()
    return { projectId: projectIdSchema.nullable().parse(projectId), status: response.status, body: seal ? seal(body) : body }
  }

  try {
    const clientKey = normalizeIdempotencyKey(request?.headers ? request.headers.get('Idempotency-Key') : null)
    if (!clientKey) return await runProducer(() => {})

    const stored = await withIdempotency(
      operation,
      ctx.user.id,
      clientKey,
      { projectId, body: requestBody },
      produceStored,
      ctx.agentId,
      ctx.teamScope,
    )
    const body = open ? open(stored.body) : stored.body
    return NextResponse.json(
      stored.idempotent_replayed ? { ...body, idempotent_replayed: true } : body,
      { status: stored.status },
    )
  } catch (error) {
    if (error instanceof UnsuccessfulResponse) return error.response
    if (producerErrors.has(error) || !(error instanceof RefusalError)) throw error
    return refusalResponse(error.refusal, request)
  }
}
