import { z } from 'zod'

export function requestErrorMessage(error: unknown): string {
  if (!(error instanceof z.ZodError)) return 'Request body is not valid JSON'
  const [issue] = error.issues
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message
}
