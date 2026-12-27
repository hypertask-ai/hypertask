import { NextRequest, NextResponse } from 'next/server'
import { createSignupContext, bindSignupCodeContext } from '@/lib/auth/signupAttributionContext'
import jwt from 'jsonwebtoken'
import crypto from 'crypto'
import { VerificationCodeService } from '@/lib/services/verificationCodeService'
import { parseSafeReturnTo } from '@/lib/auth/safeReturnTo'
import { getSessionUser } from '@/lib/auth/getSessionUser'
import { getRequestBaseUrl } from '@/lib/auth/requestBaseUrl'
import { sendEmail } from '@/lib/email/sendEmail'
import { legacySignInEmailHtml, renderSignInEmail } from '@/lib/email/signInEmail'
import prisma from '@/lib/prisma'
import { findUserByEmail } from '@/utils/controllers/users/findUserByEmail'
import { isFeatureEnabled } from '@/lib/flags'
import {
  HTPR_7553_EMAIL_STRAIGHT_BOARD_FLAG,
  HTPR_9069_EMAIL_LAYOUT_FLAG,
} from '@/lib/flags/keys'
import {
  finishStraightBoardEmailSignup,
  sendSignupVerificationEmail,
} from '@/lib/auth/emailStraightBoard'
import { signupAttributionFromHeaders } from '@/lib/telemetry/signupAnalytics'
import { unverifiedEmailAccount } from '@/lib/auth/unverifiedEmailAccount'
import type { UserId, ProjectId } from '@/lib/ids'

function looksLikeEmail(value: string) {
  const at = value.indexOf('@'), domain = value.slice(at + 1)
  return at > 0 && at === value.lastIndexOf('@') && domain.length > 2 && domain[0] !== '.' && domain.includes('.') && !domain.endsWith('.') && !/\s/.test(value)
}

const JWT_ISSUER = process.env.JWT_ISSUER || 'hypertask'
const JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'email-link'
const LINK_EXPIRY_MINUTES = 15
const CODE_EXPIRY_MINUTES = 30

type EmailVariant = { correctExpiry: boolean, firstTime: boolean, recipientId: UserId | number }

const RESEND_API_KEY = process.env.RESEND_API_KEY
const EMAIL_FROM = process.env.EMAIL_FROM || 'noreply@hypertask.ai'

function getJwtSecret() {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    throw new Error('Missing JWT_SECRET env var')
  }
  return jwtSecret
}

async function sendEmailWithLink(to: string, link: string, code: string, variant: EmailVariant) {
  if (RESEND_API_KEY) {
    try {
      await sendEmailWithResend(to, link, code, variant)
    } catch (error) {
      console.error('❌ Resend failed:', error)
      throw error
    }
  } else {
    console.log('🔗 Sign-in email skipped because Resend is not configured')
  }
}

async function sendEmailWithResend(to: string, link: string, code: string, variant: EmailVariant) {
  if (!RESEND_API_KEY) {
    throw new Error('Resend API key not configured')
  }

  const heading = variant.firstTime
    ? 'Confirm your email to open your Hypertask board'
    : 'Sign in to Hypertask'
  const introduction = variant.firstTime
    ? 'Confirm your email to land on your board, where people and AI agents work together.'
    : 'Choose your preferred sign-in method below'

  const emailInput = {
    heading,
    introduction,
    link,
    code,
    linkMinutes: variant.correctExpiry ? LINK_EXPIRY_MINUTES : 30,
    codeMinutes: variant.correctExpiry ? CODE_EXPIRY_MINUTES : 15,
    recipientId: variant.recipientId,
  }
  const styledLayout = await isFeatureEnabled(HTPR_9069_EMAIL_LAYOUT_FLAG, variant.recipientId)
  const html = styledLayout
    ? (await renderSignInEmail(emailInput)).html
    : legacySignInEmailHtml(emailInput)

  await sendEmail({
    to,
    from: `Hypertask <${EMAIL_FROM}>`,
    subject: heading,
    html,
  })
  console.log('✅ Email sent via Resend with both link and code')
}

function createEmailLoginToken(email: string, signupContextId: string | null) {
  const jti = crypto.randomUUID()
  const payload = { sub: email, ...(signupContextId ? { signupContextId } : {}) }
  const token = jwt.sign(payload, getJwtSecret(), {
    expiresIn: LINK_EXPIRY_MINUTES * 60,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    jwtid: jti,
  })
  return token
}

function generateVerificationCode(): string {
  return VerificationCodeService.generateCode()
}

function buildSignInLinkWithUTM(
  baseUrl: string,
  token: string,
  utmData: Record<string, string | undefined>,
  inviteData: { project: string, key: string, projectId: `${ProjectId}` | string },
  safeReturnTo: string | null
): string {
  const url = new URL(baseUrl);
  url.searchParams.set('token', token);

  for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
    const value = utmData[key];
    if (typeof value === 'string' && value) {
      url.searchParams.set(key, value);
    }
  }
  

  for (const key of ['project', 'key', 'projectId'] as const) {
    const value = inviteData[key];
    if (typeof value === 'string' && value) {
      url.searchParams.set(key, value);
    }
  }
  if (safeReturnTo) {
    url.searchParams.set('returnTo', safeReturnTo);
  }
  return url.toString();
}

export async function POST(request: NextRequest) {
  try {
    const { email, utmData, inviteData, returnTo: rawReturnTo, signupContext } = await request.json()

    if (!email || typeof email !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Email is required' },
        { status: 400 }
      )
    }

    const normalizedEmail = email.trim().toLowerCase()
    console.log('📧 Generating email link and code for:', normalizedEmail)

    if (!looksLikeEmail(normalizedEmail)) {
      return NextResponse.json({ success: false, error: 'Please enter a valid email address.' }, { status: 400 })
    }

    const rateLimitCheck = VerificationCodeService.isRateLimited(normalizedEmail)
    if (rateLimitCheck.limited) {
      return NextResponse.json(
        { 
          success: false, 
          error: `Please wait ${rateLimitCheck.waitTime} seconds before requesting another code`,
          waitTime: rateLimitCheck.waitTime
        },
        { status: 429 }
      )
    }

    const signupContextId = await createSignupContext(signupContext, 1800, request.headers.get("cookie"))

    let existingUser = await prisma.user.findFirst({
      where: { email: normalizedEmail },
      select: { id: true },
    })

    const utmParams = utmData && typeof utmData === 'object' ? (utmData as Record<string, string | undefined>) : {}

    const session = await getSessionUser(request.headers)
    const signupRequesterId = session?.userId ?? 0
    const safeReturnTo = parseSafeReturnTo(typeof rawReturnTo === 'string' ? rawReturnTo : null)
    const inviteCarried = Boolean(inviteData) && typeof inviteData === 'object'
      && ['project', 'key', 'projectId'].some((name) => Boolean((inviteData as Record<string, unknown>)[name]))

    if (existingUser && (await unverifiedEmailAccount(existingUser.id)) === 'blocked') {
      await sendSignupVerificationEmail(request, normalizedEmail, utmParams).catch((emailError) =>
        console.error('Failed to resend straight-board verification email:', emailError))
    }

    if (
      !existingUser &&
      !inviteCarried &&
      !safeReturnTo &&
      (await isFeatureEnabled(HTPR_7553_EMAIL_STRAIGHT_BOARD_FLAG, signupRequesterId))
    ) {
      const finished = await findUserByEmail(normalizedEmail) ? null : await finishStraightBoardEmailSignup(
        request, normalizedEmail, signupContextId,
        signupAttributionFromHeaders(request.headers, 'email', utmParams.utm_source),
      )
      if (finished) {
        if (!finished.ok) return finished.response
        await sendSignupVerificationEmail(request, normalizedEmail, utmParams).catch((emailError) =>
          console.error('Failed to send straight-board verification email:', emailError))
        return finished.response
      }
    }

    const token = createEmailLoginToken(normalizedEmail, signupContextId)
    const verificationCode = generateVerificationCode()
    
    const baseSignInUrl = `${getRequestBaseUrl(request)}/login`
    const signInLink = buildSignInLinkWithUTM(
      baseSignInUrl,
      token,
      utmParams as Record<string, string | undefined>,
      inviteData || {},
      safeReturnTo
    )
    
    await VerificationCodeService.storeCode(verificationCode, normalizedEmail, CODE_EXPIRY_MINUTES)
    if (signupContextId) await bindSignupCodeContext(normalizedEmail, verificationCode, signupContextId)

    const firstTime = !existingUser
    const recipientId = existingUser?.id ?? 0

    await sendEmailWithLink(normalizedEmail, signInLink, verificationCode, { correctExpiry: true, firstTime, recipientId })

    return NextResponse.json({
      success: true,
      message: 'Sign-in email sent with both link and code!',
    })
  } catch (error) {
    console.error('❌ Error generating email link:', error)
    
    if (error instanceof Error) {
      if (error.message.includes('Please wait')) {
        return NextResponse.json(
          { 
            success: false, 
            error: error.message,
            code: 'RATE_LIMITED'
          },
          { status: 429 }
        )
      }
      
      if (error.message.includes('already active')) {
        return NextResponse.json(
          { 
            success: false, 
            error: 'A verification code is already active for this email',
            code: 'CODE_ALREADY_ACTIVE'
          },
          { status: 409 }
        )
      }
    }
    
    return NextResponse.json(
      { 
        success: false, 
        error: 'Failed to generate sign-in email',
        code: 'INTERNAL_ERROR'
      },
      { status: 500 }
    )
  }
}
