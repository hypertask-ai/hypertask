'use client'
import { useState, Suspense, useLayoutEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import { EmailVerificationContent } from '@/components/EmailVerification/EmailVerificationContent'
import { VerificationStatusDisplay } from '@/components/EmailVerification/VerificationStatusDisplay'
import { useResendVerificationEmail } from '@/hooks/useResendVerificationEmail'
import { useEmailVerificationStatus } from '@/hooks/useEmailVerificationStatus'
import { useFlag } from '@/hooks/useFlag'

const CENTERED_WRAPPER = 'min-h-screen bg-pageBackground flex items-center justify-center p-4'
const ANCHORED_WRAPPER = 'min-h-screen bg-pageBackground flex items-start justify-center p-4 pt-12 sm:pt-20'

const VerifyEmailContent = () => {
  const searchParams = useSearchParams()
  const stableLayout = useFlag('htpr-9827-page-layout-stability')
  const [email, setEmail] = useState<string>('')
  const { isResending, errorMessage: resendErrorMessage, handleResend } = useResendVerificationEmail()

  const token = searchParams?.get('token')
  const emailParam = searchParams?.get('email')

  const { status, errorMessage, verifyWithToken } = useEmailVerificationStatus({
    token: token || null,
    enablePolling: false,
    initialStatus: stableLayout && !token ? 'pending' : 'verifying'
  })

  useLayoutEffect(() => {
    if (emailParam) {
      setEmail(emailParam)
    }
  }, [emailParam])

  const handleResendClick = () => {
    handleResend(email)
  }

  return (
    <div className={stableLayout ? ANCHORED_WRAPPER : CENTERED_WRAPPER}>
      <div className="max-w-md w-full text-center">
        {status === 'pending' ? (
          <EmailVerificationContent
            email={email}
            isResending={isResending}
            errorMessage={resendErrorMessage}
            onResend={handleResendClick}
          />
        ) : (
          <VerificationStatusDisplay
            status={status}
            errorMessage={errorMessage}
          />
        )}
      </div>
    </div>
  )
}

const VerifyEmailPage = () => {
  const stableLayout = useFlag('htpr-9827-page-layout-stability')
  return (
    <Suspense fallback={
      <div className={stableLayout ? ANCHORED_WRAPPER : 'min-h-screen bg-pageBackground flex items-center justify-center'}>
        <div className="text-white-black">Loading...</div>
      </div>
    }>
      <VerifyEmailContent />
    </Suspense>
  )
}

export default VerifyEmailPage

