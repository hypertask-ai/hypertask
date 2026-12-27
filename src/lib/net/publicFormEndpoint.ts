import { NextResponse } from 'next/server'

const OPEN_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, MCP-Protocol-Version',
}

export function openCorsPreflight(): Response {
  return new Response(null, { status: 204, headers: OPEN_CORS_HEADERS })
}

export function withOpenCors(response: NextResponse): NextResponse {
  for (const [name, value] of Object.entries(OPEN_CORS_HEADERS)) response.headers.set(name, value)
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
