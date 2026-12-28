type RequestLike = { headers?: Headers }

const PRINTABLE_REQUEST_ID = /^[ -~]{1,128}$/

export function attachRequestId<T>(request: RequestLike, result: T): T {
  if (!(result instanceof Response) || result.headers.has('x-request-id')) return result
  const supplied = request.headers?.get?.('x-request-id')?.trim() ?? ''
  try {
    result.headers.set('x-request-id', PRINTABLE_REQUEST_ID.test(supplied) ? supplied : crypto.randomUUID())
  } catch (error) {
    console.warn('[requestId] Could not set the x-request-id header', error instanceof Error ? error.message : String(error))
  }
  return result
}
