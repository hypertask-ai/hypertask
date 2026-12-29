import { waitUntil } from '@vercel/functions'
import { maybeSendWelcomeEmail } from '@/lib/onboarding/emails/welcome'
import { maybeScheduleAgentNudge } from '@/lib/onboarding/emails/agentNudge'
import type { GenericEndpointContext } from '@better-auth/core'
import type { BetterAuthPlugin } from 'better-auth'
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api'

import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  sessionCookieOptions,
  signSession,
} from '@/lib/auth/session'
import { endAllSessionsForUser, revokeSessionToken } from '@/lib/auth/sessionRevocation'
import { unverifiedEmailAccount } from '@/lib/auth/unverifiedEmailAccount'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_11119_END_UNPROVEN_SESSIONS_FLAG } from '@/lib/flags/definitions/htpr-11119-end-unproven-sessions'
import { slimUserForCookie } from '@/lib/auth/slimUserCookie'
import { getThemeCookieOptions } from '@/lib/auth/themeCookie'
import authConfig from '@/lib/configs/auth.config'
import { themeCookieSeedValue } from '@/lib/themePreferences'
import prisma from '@/lib/prisma'
import { adoptGuestBoards } from '@/utils/controllers/demo/adoptGuestBoards'
import { resolveLoginBoard } from '@/utils/controllers/demo/resolveLoginBoard'
import { provisionFirstWorkspace } from '@/utils/controllers/users/provisionFirstWorkspace'
import { companyRoleOptions, companySizeOptions } from '@/lib/constants/constants'
import type { IUser } from '@/models/model'
import type { UserId } from '@/lib/ids'

export const newGoogleSignupRequests = new WeakMap<Request, number>()

const EMAIL_PROOF_PATHS = ['/magic-link/verify', '/sign-in/email-otp']
const newlyProvenEmailRequests = new WeakSet<Request>()

type LegacyCookieCtx = {
  setCookie: (name: string, value: string, options: Record<string, unknown>) => void
  getCookie?: (name: string) => string | undefined | null
}

async function setLegacyCookiesForUser(ctx: LegacyCookieCtx, userId: UserId | number) {
  const userData = await prisma.user.findUnique({
    where: { id: userId },
    include: { UserSetting: true, userPicture: true },
  })
  if (!userData) {
    return null
  }

  ctx.setCookie('nookies_user', JSON.stringify(slimUserForCookie(userData)), {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: SESSION_TTL_SECONDS,
    path: '/',
  })
  ctx.setCookie(
    SESSION_COOKIE,
    signSession({ id: userData.id, email: userData.email }, SESSION_TTL_SECONDS),
    sessionCookieOptions(SESSION_TTL_SECONDS)
  )
  const existingTheme = ctx.getCookie?.(authConfig.cookies.theme) ?? undefined
  const themeToSeed = themeCookieSeedValue(existingTheme)
  if (themeToSeed) {
    ctx.setCookie(
      authConfig.cookies.theme,
      themeToSeed,
      getThemeCookieOptions()
    )
  }
  ctx.setCookie('signup_source', 'better_auth', {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 604800,
    path: '/',
  })

  const previousBoard = ctx.getCookie?.('previousBoard')
  const loginBoard = previousBoard ? await resolveLoginBoard(userId, previousBoard) : undefined
  if (loginBoard !== undefined) {
    const value = loginBoard
      ? previousBoard?.split('|&|')[0] === `project-${loginBoard.id}`
        ? previousBoard
        : `project-${loginBoard.id}|&|`
      : ''
    ctx.setCookie('previousBoard', value, {
      httpOnly: false,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: loginBoard ? 604800 : 0,
      path: '/',
    })
  }

  if (!previousBoard || loginBoard === null) {
    const owned = await prisma.project.findFirst({
      where: { ownerId: userId, status: 'Normal' },
      orderBy: { tasks: { _count: 'desc' } },
      select: { id: true, _count: { select: { tasks: true } } },
    })
    const board =
      owned && owned._count.tasks > 0
        ? { id: owned.id }
        : await prisma.project.findFirst({
            where: {
              status: 'Normal',
              members: { some: { userId, agentId: null } },
            },
            orderBy: { createdAt: 'asc' },
            select: { id: true },
          })
    if (board) {
      ctx.setCookie('previousBoard', `project-${board.id}|&|`, {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 604800,
        path: '/',
      })
    }
  }

  return userData
}

export async function endSessionsBeforeEmailProof(userId: UserId | number, currentToken: string): Promise<void> {
  if (await isFeatureEnabled(HTPR_11119_END_UNPROVEN_SESSIONS_FLAG, userId)) {
    const ended = await endAllSessionsForUser(userId as UserId, { exceptBetterAuthToken: currentToken })
    if (!ended) console.error('Email sign-in could not end the earlier sessions for user', userId)
  }
}

export function legacyCookiePlugin() {
  return {
    id: 'legacy-cookie-bridge',
    init: () => ({
      options: {
        databaseHooks: {
          user: {
            update: {
              before: async (user, context) => {
                if (user.emailVerified && context?.request && EMAIL_PROOF_PATHS.includes(context.path)) {
                  newlyProvenEmailRequests.add(context.request)
                }
              },
            },
          },
        },
      },
    }),
    endpoints: {
      bridgeLegacySession: createAuthEndpoint(
        '/bridge-legacy-session',
        {
          method: 'POST',
          requireHeaders: true,
          disableBody: true,
        },
        async (ctx: GenericEndpointContext) => {
          const session = await getSessionFromCtx(ctx)
          if (!session) {
            throw APIError.fromStatus('UNAUTHORIZED', {
              message: 'No active session',
            })
          }

          const userId = Number(session.user.id)
          if (!Number.isFinite(userId)) {
            throw APIError.fromStatus('UNAUTHORIZED', {
              message: 'No active session',
            })
          }

          if (
            (await isFeatureEnabled(HTPR_11119_END_UNPROVEN_SESSIONS_FLAG, userId)) &&
            (await unverifiedEmailAccount(userId as UserId)) !== 'allowed'
          ) {
            throw APIError.fromStatus('FORBIDDEN', {
              message: 'Please confirm your email first',
              code: 'EMAIL_UNVERIFIED',
            })
          }

          const userData = await setLegacyCookiesForUser(ctx, userId)
          if (!userData) {
            throw APIError.fromStatus('UNAUTHORIZED', {
              message: 'No active session',
            })
          }

          const hasProjects = Boolean(
            await prisma.project.findFirst({
              where: {
                members: { some: { userId, agentId: null } },
              },
              select: { id: true },
            })
          )

          return ctx.json({ ok: true, hasProjects })
        }
      ),
    },
    hooks: {
      after: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const newSession = ctx.context.newSession
            if (!newSession) return

            const userId = Number(newSession.user.id) as UserId
            if (!Number.isFinite(userId)) return

            if (ctx.request && newlyProvenEmailRequests.delete(ctx.request)) {
              await endSessionsBeforeEmailProof(userId, newSession.session.token)
            }

            if (ctx.path === '/callback/google' && ctx.request && newGoogleSignupRequests.get(ctx.request) === userId) {
              newGoogleSignupRequests.delete(ctx.request)
              try {
                {
                  const user = await prisma.user.findUnique({ where: { id: userId } })
                  if (!user) throw new Error('New Google signup user not found')
                  await provisionFirstWorkspace(
                    user as unknown as IUser,
                    ctx.getCookie?.(SESSION_COOKIE),
                    'MyTeam',
                    'MyBoard',
                    companySizeOptions[0],
                    companyRoleOptions[0],
                    { keepDemoBoard: true, onlyIfEmpty: true },
                  )
                }
              } catch (error) {
                console.error('Google signup workspace provisioning failed (non-fatal):', { userId, error })
              }
            }
            await adoptGuestBoards(ctx.getCookie?.(SESSION_COOKIE), userId)

            const userData = await setLegacyCookiesForUser(ctx, userId)
            if (userData && (
              ctx.path?.startsWith('/callback/') ||
              ctx.path === '/magic-link/verify' ||
              ctx.path === '/sign-in/email-otp' ||
              ctx.path === '/sign-in/email' ||
              ctx.path === '/sign-in/social' ||
              ctx.path === '/passkey/verify-authentication'
            )) {
              try {
                waitUntil(maybeSendWelcomeEmail(userId))
                waitUntil(maybeScheduleAgentNudge(userId))
              } catch (error) {
                console.error('[onboarding/welcome] scheduling failed', error)
              }
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === '/sign-out' || ctx.path === '/multi-session/set-active',
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.path === '/multi-session/set-active' && !ctx.context.newSession) return
            await revokeSessionToken(ctx.getCookie?.(SESSION_COOKIE) ?? undefined)
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
