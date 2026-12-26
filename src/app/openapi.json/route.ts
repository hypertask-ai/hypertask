import { NextResponse } from 'next/server'
import openapiSpec from '@/generated/openapi.json'

export async function GET() {
  return NextResponse.json(openapiSpec, {
    headers: {
      'Content-Type': 'application/openapi+json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}
