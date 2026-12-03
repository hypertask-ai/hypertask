'use client'

import React from 'react'
import { cn } from '@/utils/undoActions/helperFuncs'
import { EmailAuthState, EmailAuthHandlers } from './useEmailAuth'
import { CircleQuestionMark } from 'lucide-react'
import authConfig from '@/lib/configs/auth.config'

export interface EmailAuthStyleConfig {
  container?: string
  card?: string
  iconWrapper?: string
  icon?: string
  input?: string
  button?: string
  buttonPrimary?: string
  buttonSecondary?: string
  error?: string
  text?: string
  textSecondary?: string
  heading?: string
  emphasis?: string
  link?: string
}

const troubleshootingUrl = "https://help.hypertask.ai/help/troubleshooting-email-login-magic-link"
const defaultCard = "rounded-[4px] border-thin border-border-light-gray-thin p-6"
const defaultIconWrapper = "mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-[4px] bg-active-list-element"
const defaultIcon = "h-6 w-6 text-white-black"
const defaultInput = "h-12 w-full rounded-[4px] border-thin border-border-light-gray-thin bg-active-list-element px-4 py-0 text-base text-white-black placeholder:text-text-light-gray focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border sm:text-content"
const defaultButtonPrimary = "h-12 w-full rounded-[4px] bg-shadcn-primary px-4 py-0 text-content font-medium text-primary-foreground transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border disabled:cursor-not-allowed disabled:opacity-50"
const defaultButtonSecondary = "h-12 w-full rounded-[4px] bg-active-list-element px-4 py-0 text-content font-medium text-white-black transition-colors hover:bg-hover-active focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border disabled:cursor-not-allowed disabled:opacity-50"
const defaultError = "rounded-[4px] border-thin border-destructive/30 bg-destructive/10 p-3 text-left text-content text-destructive"
const defaultFieldError = "text-content text-destructive"
const defaultText = "text-text-light-gray"
const defaultTextSecondary = "text-text-light-gray hover:text-white-black"
const defaultHeading = "text-white-black"
const defaultEmphasis = "font-semibold text-white-black"
const defaultLink = "inline-flex items-center gap-1.5 text-content text-text-light-gray transition-colors hover:text-white-black"

const primaryButton = (styleConfig?: EmailAuthStyleConfig) =>
  cn(styleConfig?.button, styleConfig?.buttonPrimary ?? defaultButtonPrimary)

const secondaryButton = (styleConfig?: EmailAuthStyleConfig) =>
  cn(styleConfig?.button, styleConfig?.buttonSecondary ?? defaultButtonSecondary)

function TroubleLink({ href, styleConfig }: { href: string; styleConfig?: EmailAuthStyleConfig }) {
  return (
    <div className="mt-4 text-center">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={styleConfig?.link ?? defaultLink}
      >
        <CircleQuestionMark className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
        <span>Trouble logging in?</span>
      </a>
    </div>
  )
}

function InboxHeader({ title, body, iconPath, state, styleConfig }: {
  title: string
  body: string
  iconPath: string
  state: EmailAuthState
  styleConfig?: EmailAuthStyleConfig
}) {
  return (
    <div className="text-center mb-6">
      <div className={styleConfig?.iconWrapper ?? defaultIconWrapper}>
        <svg className={styleConfig?.icon ?? defaultIcon} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={iconPath} />
        </svg>
      </div>
      <h2 className={cn("text-subheading font-semibold mb-2", styleConfig?.heading ?? defaultHeading)}>
        {title}
      </h2>
      <p className={cn("mb-4", styleConfig?.text ?? defaultText)}>
        {body}
      </p>
      <p className={cn("text-content mb-4", styleConfig?.textSecondary ?? defaultTextSecondary)}>
        Please check your inbox at <strong className={styleConfig?.emphasis ?? defaultEmphasis}>{state.email}</strong>
      </p>
    </div>
  )
}

interface EmailFormProps {
  state: EmailAuthState
  handlers: EmailAuthHandlers
  styleConfig?: EmailAuthStyleConfig
}

export function EmailForm({ state, handlers, styleConfig }: EmailFormProps) {
  return (
    <div className={cn("w-full", styleConfig?.container)}>
      <form onSubmit={handlers.handleSubmit} className="space-y-4">
        <div>
          <input
            id="email"
            type="email"
            inputMode="email"
            autoComplete="username webauthn"
            aria-label="Email address"
            value={state.email}
            onChange={(e) => handlers.setEmail(e.target.value)}
            className={styleConfig?.input ?? defaultInput}
            placeholder="Enter your email address..."
            required
          />
          {state.errors.email && (
            <p className={cn("mt-2", styleConfig?.error ?? defaultFieldError)}>
              {state.errors.email}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={state.isLoading}
          className={primaryButton(styleConfig)}
        >
          {state.isLoading ? 'Sending Link...' : 'Continue with email'}
        </button>

        {state.errors.general && (
          <div className={styleConfig?.error ?? defaultError}>
            {state.errors.general}
          </div>
        )}
      </form>

      <TroubleLink href={authConfig.emailLink.troubleshootingUrl} styleConfig={styleConfig} />
    </div>
  )
}

interface LinkSentProps {
  state: EmailAuthState
  handlers: EmailAuthHandlers
  styleConfig?: EmailAuthStyleConfig
}

export function LinkSent({ state, handlers, styleConfig }: LinkSentProps) {
  return (
    <div className={cn("w-full max-w-md mx-auto", styleConfig?.container)}>
      <div className={styleConfig?.card ?? defaultCard}>
        <InboxHeader
          title="Check your email"
          body="We've sent you a temporary login link and verification code."
          iconPath="M3 8l7.89 4.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
          state={state}
          styleConfig={styleConfig}
        />

        <div className="space-y-3">
          <button
            onClick={handlers.enterCodeManually}
            className={primaryButton(styleConfig)}
          >
            Enter code manually
          </button>

          <button
            onClick={handlers.resendLink}
            disabled={state.isLoading}
            className={secondaryButton(styleConfig)}
          >
            {state.isLoading ? 'Sending...' : 'Resend Link'}
          </button>

          <button
            onClick={handlers.resetForm}
            className={cn("w-full text-content py-2", styleConfig?.textSecondary ?? defaultTextSecondary)}
          >
            &larr; Use a different email
          </button>
        </div>

        {state.errors.general && (
          <div className={cn("mt-4", styleConfig?.error ?? defaultError)}>
            {state.errors.general}
          </div>
        )}

        <TroubleLink href={troubleshootingUrl} styleConfig={styleConfig} />
      </div>
    </div>
  )
}

interface CodeInputProps {
  state: EmailAuthState
  handlers: EmailAuthHandlers
  styleConfig?: EmailAuthStyleConfig
}

export function CodeInput({ state, handlers, styleConfig }: CodeInputProps) {
  return (
    <div className={cn("w-full max-w-md mx-auto", styleConfig?.container)}>
      <div className={styleConfig?.card ?? defaultCard}>
        <InboxHeader
          title="Enter verification code"
          body="We've sent you a temporary login code."
          iconPath="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
          state={state}
          styleConfig={styleConfig}
        />

        <form onSubmit={handlers.handleVerificationCode} className="space-y-4">
          <div>
            <input
              id="verification-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label="Verification code"
              value={state.verificationCode}
              onChange={(e) => handlers.setVerificationCode(e.target.value)}
              className={cn(styleConfig?.input ?? defaultInput, "text-center tracking-widest text-base sm:text-subheading")}
              placeholder="Enter code"
              maxLength={6}
              required
            />
            {state.errors.code && (
              <p className={cn("mt-2", styleConfig?.error ?? defaultFieldError)}>
                {state.errors.code}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={state.isLoading}
            className={primaryButton(styleConfig)}
          >
            {state.isLoading ? 'Verifying...' : 'Continue with login code'}
          </button>
        </form>

        <div className="mt-4 space-y-2">
          <button
            onClick={() => handlers.setStep('link-sent')}
            className={cn("w-full text-content py-2", styleConfig?.textSecondary ?? defaultTextSecondary)}
          >
            &larr; Back to email options
          </button>

          <button
            onClick={handlers.resetForm}
            className={cn("w-full text-content py-2", styleConfig?.textSecondary ?? defaultTextSecondary)}
          >
            Use a different email
          </button>
        </div>

        {state.errors.general && (
          <div className={cn("mt-4", styleConfig?.error ?? defaultError)}>
            {state.errors.general}
          </div>
        )}

        <TroubleLink href={troubleshootingUrl} styleConfig={styleConfig} />
      </div>
    </div>
  )
}

interface SigningInProps {
  state: EmailAuthState
  handlers: EmailAuthHandlers
  styleConfig?: EmailAuthStyleConfig
}

export function SigningIn({ state, handlers, styleConfig }: SigningInProps) {
  return (
    <div className={cn("w-full max-w-md mx-auto", styleConfig?.container)}>
      <div className={styleConfig?.card ?? defaultCard}>
        <div className="text-center">
          <div className="relative mb-6" aria-hidden="true">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto"></div>
            <div className="absolute inset-0 rounded-full border-2 border-gray-600 mx-auto h-12 w-12"></div>
          </div>

          <h2 className={cn("text-subheading font-semibold mb-2", styleConfig?.heading ?? defaultHeading)}>
            Signing you in...
          </h2>
          <p className={cn("mb-4", styleConfig?.text ?? defaultText)}>
            Processing your email link authentication
          </p>

          {state.email && (
            <p className={cn("text-content mb-4", styleConfig?.textSecondary ?? defaultTextSecondary)}>
              Signing in as: <span className={styleConfig?.emphasis ?? defaultEmphasis}>{state.email}</span>
            </p>
          )}

          <div className={cn("flex items-center justify-center space-x-2 text-meta", styleConfig?.textSecondary ?? defaultTextSecondary)}>
            <div className="w-2 h-2 bg-blue-500 rounded-full animate-pulse"></div>
            <span>Verifying email link</span>
          </div>
        </div>

        {state.errors.general && (
          <div className={cn("mt-6", styleConfig?.error ?? defaultError)}>
            {state.errors.general}
            <button
              onClick={() => handlers.setStep('form')}
              className={cn(styleConfig?.link ?? defaultLink, "block w-full mt-2 text-center")}
            >
              Enter email manually →
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
