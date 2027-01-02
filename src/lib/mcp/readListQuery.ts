import { NextResponse } from 'next/server'
import { buildFieldError } from './fieldError'
import {
  applyCollectionQuery,
  ListQueryParseError,
  parseListQueryFromSearchParams,
  type CollectionQueryResult,
  type ListFilterKey,
  type ParsedListQuery,
} from './listQuery'
import { strictBooleanParam } from './registry/list-params'

const BOOLEAN_PARAMS = ['include_activity', 'include_hidden']

function listQueryValidationError(message: string): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: 'Validation error',
      message,
    },
    { status: 400 },
  )
}

export function refuseLooseBooleans(searchParams: URLSearchParams, names: readonly string[]): NextResponse | null {
  for (const name of names) {
    const parsed = strictBooleanParam(name).safeParse(searchParams.get(name))
    if (!parsed.success) {
      const refused = buildFieldError('invalid_field', name, parsed.error.issues[0].message, [true, false])
      return NextResponse.json(refused, { status: 400 })
    }
  }
  return null
}

export function readListQuery(
  searchParams: URLSearchParams,
  allowedFilterKeys?: readonly ListFilterKey[],
): { listQuery: ParsedListQuery | null; error?: NextResponse } {
  const looseBoolean = refuseLooseBooleans(searchParams, BOOLEAN_PARAMS)
  if (looseBoolean) return { listQuery: null, error: looseBoolean }
  try {
    return { listQuery: parseListQueryFromSearchParams(searchParams, allowedFilterKeys) }
  } catch (error) {
    if (error instanceof ListQueryParseError) {
      return {
        listQuery: null,
        error: listQueryValidationError(error.message),
      }
    }
    throw error
  }
}

export function tryApplyCollectionQuery<T extends object>(
  items: T[],
  listQuery: ParsedListQuery,
  options: { searchFields: string[]; idField?: string } = { searchFields: [] },
):
  | { ok: true; value: CollectionQueryResult<T> }
  | { ok: false; error: NextResponse } {
  try {
    return { ok: true, value: applyCollectionQuery(items, listQuery, options) }
  } catch (error) {
    if (error instanceof ListQueryParseError) {
      return { ok: false, error: listQueryValidationError(error.message) }
    }
    throw error
  }
}
