'use client'
import React, { useState } from 'react'
import Image from 'next/image'
import { cn } from '@/utils/undoActions/helperFuncs'
import LoginButton from '../LoginButton'
import EmailAuth from '../EmailAuth'
import UTMCookieHandler from '@/components/analytics/StoreUTM'
import { useSearchParams } from 'next/navigation'

const LoginMinimal = () => {
    const [showEmailForm, setShowEmailForm] = useState(false)
    const searchParams = useSearchParams()

    return (
        <>
            <UTMCookieHandler />
            <div className={cn(
                "min-h-[100svh] w-full flex items-center justify-center",
                "bg-pageBackground text-white-black",
                "p-8"
            )}>
                <div className="w-full max-w-md flex flex-col items-center">
                    <Image
                        src="/loginLogoMain.png"
                        alt="Hypertask logo"
                        className="object-contain mb-8 invert dark:invert-0"
                        width={48}
                        height={48}
                    />


                    <span className="text-emphasis  font-medium text-white-black mb-6">
                        Log in to Hypertask
                    </span>

                    {searchParams?.get('authError') === 'google_signup_disabled' && (
                        <p className="text-content text-pull-request-checks-red" role="alert">
                            Google sign-in didn&apos;t work. Please try again, or sign in with your email.
                        </p>
                    )}

                    {showEmailForm ? (
                        <div className="min-w-[288px] space-y-4">
                            <EmailAuth />
                            <button
                                onClick={() => setShowEmailForm(false)}
                                className="w-full text-center text-content text-text-light-gray hover:text-white-black transition-colors"
                            >
                                ← Back to login
                            </button>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-3 w-[288px]">

                            <LoginButton
                                className="w-full h-12 sm:w-full font-medium shadow-sm text-content"
                                size="small"
                                iconClassName="hidden"
                            />

                            <button
                                onClick={() => setShowEmailForm(true)}
                                className={cn(
                                    "w-full py-3 h-12 px-6",
                                    "bg-shadcn-primary text-primary-foreground",
                                    "rounded flex items-center justify-center gap-3",
                                    "cursor-pointer font-medium",
                                    "transition-all  shadow-sm",
                                    "hover:opacity-80"
                                )}
                            >
                                <span className="text-content sm:text-content">
                                    Continue with email
                                </span>
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </>
    )
}

export default LoginMinimal
