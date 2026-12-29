import { DATABASE_INT_MAX } from '@/lib/ids'
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams'
import { parsePositiveInt } from '@/lib/parsePositiveInt'

export type ParsedInt32Id = { ok: true; value: number | null } | { ok: false; message: string }

export function parsePositiveInt32(raw: string | null, name = 'project_id'): ParsedInt32Id {
  if (raw === null) return { ok: true, value: null }

  const digits = raw.trim()
  if (!/^[1-9]\d*$/.test(digits)) return { ok: false, message: `${name} must be a positive integer` }

  const value = Number(digits)
  return findIdParamOutOfRange({ [name]: value })
    ? { ok: false, message: idOutOfRangeMessage(name) }
    : { ok: true, value }
}

export function parseInt32Id(raw: unknown): number | null {
  return parsePositiveInt(raw, { max: DATABASE_INT_MAX })
}

export function parseInt32IdOrNaN(raw: unknown): number {
  return parseInt32Id(raw) ?? NaN
}
