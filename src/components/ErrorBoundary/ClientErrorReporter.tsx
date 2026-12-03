'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { installErrorBreadcrumbs, maskRoutePath, recordErrorBreadcrumb } from '@/lib/telemetry/errorBreadcrumbs'
import {
  reportClientError,
  type ClientErrorPayload,
} from '@/lib/telemetry/reportClientError'
import { wasShareHydrationErrorReported } from '@/lib/telemetry/shareHydrationDiagnostics'
import { axiosErrorDiagnostics } from '@/lib/telemetry/axiosErrorDiagnostics'
import { isResizeObserverLoopMessage } from '@/lib/analytics/browserNoise'
import { isChunkLoadError } from '@/utils/helperFunctions/isChunkLoadError'
import {
  browserChunkRecovery,
  recoverChunkLoad,
  type ChunkRecoveryEnvironment,
} from '@/utils/helperFunctions/chunkLoadRecovery'

type ClientFailureEnvironment = ChunkRecoveryEnvironment & {
  report: (payload: ClientErrorPayload) => void
}

type ClientErrorEvent = Pick<
  ErrorEvent,
  'error' | 'message' | 'filename' | 'lineno' | 'colno'
>

export async function handleClientError(
  event: ClientErrorEvent,
  environment: ClientFailureEnvironment
): Promise<void> {
  if (wasShareHydrationErrorReported(event.error)) return
  if (isResizeObserverLoopMessage(event.message)) return
  if (isChunkLoadError(event.error) && (await recoverChunkLoad(environment))) return
  environment.report({
    source: 'window.onerror',
    message: event.message,
    stack:
      event.error?.stack ||
      (event.filename
        ? `${event.filename}:${event.lineno}:${event.colno}`
        : undefined),
  })
}

export async function handleClientRejection(
  reason: unknown,
  environment: ClientFailureEnvironment
): Promise<void> {
  const error =
    reason && typeof reason === 'object'
      ? (reason as { message?: string; stack?: string })
      : null
  const payload: ClientErrorPayload = {
    source: 'unhandledrejection',
    message:
      typeof reason === 'string'
        ? reason
        : error?.message || 'Unhandled promise rejection',
    stack: typeof reason === 'string' ? undefined : error?.stack,
    extra: axiosErrorDiagnostics(reason),
  }

  if (isChunkLoadError(reason) && (await recoverChunkLoad(environment))) return

  environment.report(payload)
}

export default function ClientErrorReporter() {
  const pathname = usePathname()
  useEffect(() => {
    if (pathname) recordErrorBreadcrumb(`route:${maskRoutePath(pathname)}`)
  }, [pathname])
  useEffect(() => {
    const uninstallBreadcrumbs = installErrorBreadcrumbs()
    const environment = (): ClientFailureEnvironment => ({
      ...browserChunkRecovery(),
      report: reportClientError,
    })
    const onError = (e: ErrorEvent) => {
      void handleClientError(e, environment())
    }
    const onRejection = (e: PromiseRejectionEvent) => {
      void handleClientRejection(e.reason, environment())
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      uninstallBreadcrumbs()
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])

  return null
}
