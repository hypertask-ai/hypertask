import { NextResponse } from 'next/server'
import openapiSpec from '@/generated/openapi.json'
import { methodNotAllowedProblem } from '@/lib/api/methodNotAllowedProblem'

const publicPaths = Object.fromEntries(
  Object.entries<Record<string, object>>(openapiSpec.paths)
    .filter(([, item]) => !Object.values(item).some((operation) => 'x-internal' in operation)),
)

const ANY_ORIGIN = { 'Access-Control-Allow-Origin': '*' }

export async function GET() {
  return NextResponse.json({ ...openapiSpec, paths: publicPaths }, {
    headers: {
      ...ANY_ORIGIN,
      'Content-Type': 'application/openapi+json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}

const ALLOWED_METHODS = 'GET, HEAD, OPTIONS'

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...ANY_ORIGIN, Allow: ALLOWED_METHODS, 'Access-Control-Allow-Methods': ALLOWED_METHODS } })
}

const refuseMethod = (request: Request) => methodNotAllowedProblem(request, ALLOWED_METHODS)

export { refuseMethod as POST, refuseMethod as PUT, refuseMethod as PATCH, refuseMethod as DELETE }
