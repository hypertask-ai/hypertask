import { createHmac, timingSafeEqual } from 'crypto'
export const SUCCESS_REDIRECT_TOKEN_TTL_SECONDS = 600
function getSecret(): string | null {
  return process.env.SESSION_SECRET || process.env.JWT_SECRET || null
}
function canonical(redirectUri: string, code: string | null | undefined, expiresAt: number): string {
  return JSON.stringify(['oauth-success-v1', redirectUri, code ?? '', expiresAt])
}
function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}
export function signSuccessRedirectToken(redirectUri: string, code?: string | null, ttlSeconds: number = SUCCESS_REDIRECT_TOKEN_TTL_SECONDS): string {
  const secret = getSecret()
  if (!secret) throw new Error('Missing SESSION_SECRET or JWT_SECRET env var')
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds
  return `${expiresAt}.${sign(canonical(redirectUri, code, expiresAt), secret)}`
}
export function verifySuccessRedirectToken(token: string | null | undefined, redirectUri: string, code?: string | null): boolean {
  if (!token) return false
  const secret = getSecret()
  if (!secret) return false
  const separatorIndex = token.indexOf('.')
  if (separatorIndex < 1) return false
  const expiresAt = Number(token.slice(0, separatorIndex))
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return false
  const presented = Buffer.from(token.slice(separatorIndex + 1), 'utf8')
  const expected = Buffer.from(sign(canonical(redirectUri, code, expiresAt), secret), 'utf8')
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}
