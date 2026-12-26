import { problemFields } from '@/lib/api/problemDetails'

export type McpFieldErrorCode =
  | 'invalid_field'
  | 'missing_field'
  | 'not_found'
  | 'forbidden'

export type McpAllowedValue = string | number | boolean | null

const FIELD_ERROR_STATUS: Record<McpFieldErrorCode, number> = {
  invalid_field: 400,
  missing_field: 400,
  not_found: 404,
  forbidden: 403,
}

export function buildFieldError(
  code: McpFieldErrorCode,
  field: string,
  message: string,
  allowedValues?: readonly McpAllowedValue[]
) {
  return {
    success: false as const,
    error: message,
    code,
    field,
    ...(allowedValues !== undefined
      ? { allowed_values: [...allowedValues] }
      : {}),
    ...problemFields(FIELD_ERROR_STATUS[code], message),
  }
}
