import { z } from 'zod'

export function requestErrorMessage(error: unknown): string {
  if (!(error instanceof z.ZodError)) return 'Invalid request: Request body is not valid JSON'
  const [issue] = error.issues
  const detail = issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message
  return `Invalid request: ${detail}`
}
