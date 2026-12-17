const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const {
  GETTING_STARTED_MARKERS,
  buildOnboardingWelcomeUrl,
  missingGettingStartedMarkers,
  shouldRunOnboardingDismissCheck,
} = loadModule('e2e/smoke/lib/onboardingSidebarSmoke.ts')

test('onboarding welcome URL keeps existing query parameters', () => {
  assert.equal(buildOnboardingWelcomeUrl('/project?id=15'), '/project?id=15&welcome_ai=1')
  assert.equal(buildOnboardingWelcomeUrl('/project'), '/project?welcome_ai=1')
})

test('getting-started markers report only the markers that are missing', () => {
  assert.deepEqual(missingGettingStartedMarkers(GETTING_STARTED_MARKERS.join('\n')), [])
  assert.deepEqual(missingGettingStartedMarkers('# Hypertask Agent Getting Started\nhypertask status'), [
    'hypertask login',
    'read-only',
  ])
})

test('onboarding dismiss check runs only for PR runs outside post-deploy', () => {
  assert.equal(shouldRunOnboardingDismissCheck({ BROWSER_SMOKE_PR: '1', SMOKE_POSTDEPLOY: '1' }), false)
  assert.equal(shouldRunOnboardingDismissCheck({}), false)
  assert.equal(shouldRunOnboardingDismissCheck({ SMOKE_POSTDEPLOY: '0' }), false)
  assert.equal(shouldRunOnboardingDismissCheck({ BROWSER_SMOKE_PR: '1' }), true)
  assert.equal(shouldRunOnboardingDismissCheck({ BROWSER_SMOKE_PR: '1', SMOKE_POSTDEPLOY: '0' }), true)
})
