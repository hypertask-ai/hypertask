import { NextResponse } from 'next/server'

type PublicMethod = 'GET' | 'POST'

const openCorsHeaders = (method: PublicMethod) => ({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': `${method}, OPTIONS`,
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, MCP-Protocol-Version',
})

export function openCorsPreflight(method: PublicMethod = 'POST'): Response {
  return new Response(null, { status: 204, headers: openCorsHeaders(method) })
}

export function withOpenCors(response: NextResponse, method: PublicMethod = 'POST'): NextResponse {
  for (const [name, value] of Object.entries(openCorsHeaders(method))) response.headers.set(name, value)
  return response
}

export function invalidRequest(description: string): NextResponse {
  return NextResponse.json({ error: 'invalid_request', error_description: description }, { status: 400 })
}

export async function readFormBody(request: Request): Promise<FormData | null> {
  try {
    return await request.formData()
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
}

export function hasNulByte(values: Iterable<unknown>): boolean {
  return Array.from(values).some((value) => typeof value === 'string' && value.includes('\0'))
}
