export const ONBOARDING_FLAG = 'htpr-10417-sidebar-onboarding'
export const GUIDE_PROMPT = 'Your board is live. How do you want to start?'
export const CHOICES = ['Connect my coding agent', 'Build a board for my project', 'Just let me look around'] as const
export const GETTING_STARTED_MARKERS = ['# Hypertask Agent Getting Started', 'hypertask status', 'hypertask login', 'read-only'] as const

export function buildOnboardingWelcomeUrl(boardPath: string): string {
  return `${boardPath}${boardPath.includes('?') ? '&' : '?'}welcome_ai=1`
}

export function missingGettingStartedMarkers(body: string): string[] {
  return GETTING_STARTED_MARKERS.filter((marker) => !body.includes(marker))
}

export function shouldRunOnboardingDismissCheck(env: Record<string, string | undefined>): boolean {
  return Boolean(env.BROWSER_SMOKE_PR) && env.SMOKE_POSTDEPLOY !== '1'
}
