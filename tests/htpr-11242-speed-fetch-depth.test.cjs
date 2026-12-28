const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const yaml = require('js-yaml')

test('the nightly speed base fetches enough history to reach 48 hours back', () => {
  const workflow = yaml.load(readFileSync(path.join(__dirname, '../.github/workflows/mcp-api-speed.yml'), 'utf8'))
  const checkout = workflow.jobs.build.steps.find((step) => step.with?.['fetch-depth'])
  assert.equal(checkout.with['fetch-depth'], "${{ github.event_name == 'schedule' && matrix.target == 'base' && 1000 || 1 }}")
})
