const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const source = fs.readFileSync(
  path.join(__dirname, '..', 'src/components/Modals/ViewModals/ManageViewsModals.tsx'),
  'utf8'
)

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `missing marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing end marker after ${startMarker}`)
  return source.slice(start, end)
}

test('Manage views switches pin their absolute thumbs to the left edge of the track', () => {
  const zeroTasks = section('Show views with 0 tasks', 'Overflow hidden')
  const zeroThumb = zeroTasks.match(/<div className=\{`absolute[^`]*`\}/)
  assert.ok(zeroThumb, 'Show views with 0 tasks thumb is absolute')
  assert.match(zeroThumb[0], /\bleft-0\b/, 'Show views with 0 tasks thumb pins left-0')

  const overflow = section('<button\n                                    type="button"\n                                    role="switch"\n                                    aria-label="Overflow hidden"', 'placeholder="Search views"')
  const overflowButton = overflow.match(/<button[\s\S]*?className="([^"]*)"/)
  assert.ok(overflowButton, 'Overflow hidden switch is a button')
  assert.match(overflowButton[1], /\btext-left\b/, 'Overflow hidden button resets centered button text alignment')
  const overflowThumb = overflow.match(/<span className=\{`absolute[^`]*`\}/)
  assert.ok(overflowThumb, 'Overflow hidden thumb is absolute')
  assert.match(overflowThumb[0], /\bleft-0\b/, 'Overflow hidden thumb pins left-0')
})
