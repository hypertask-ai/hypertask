import { NextResponse } from 'next/server'
import openapiSpec from '@/generated/openapi.json'
import { methodNotAllowedProblem } from '@/lib/api/methodNotAllowedProblem'

const publicPaths = Object.fromEntries(
  Object.entries<Record<string, object>>(openapiSpec.paths)
    .filter(([, item]) => !Object.values(item).some((operation) => 'x-internal' in operation)),
)

export async function GET() {
  return NextResponse.json({ ...openapiSpec, paths: publicPaths }, {
    headers: {
      'Content-Type': 'application/openapi+json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}

const refuseMethod = (request: Request) => methodNotAllowedProblem(request, 'GET, HEAD, OPTIONS')

export { refuseMethod as POST, refuseMethod as PUT, refuseMethod as PATCH, refuseMethod as DELETE }
