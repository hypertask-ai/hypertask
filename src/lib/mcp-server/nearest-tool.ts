import { DESCRIBE_TOOL_NAME, SEARCH_TOOLS_NAME } from './config/tool-summaries'

const CODE_SEARCH_TOOL_NAME = 'hypertask_code_search'

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/[-.\s]+/g, '_')
}

function editDistance(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 0; i < left.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < right.length; j++) {
      next.push(
        Math.min(
          next[j] + 1,
          row[j + 1] + 1,
          row[j] + (left[i] === right[j] ? 0 : 1)
        )
      )
    }
    row = next
  }
  return row[right.length]
}

export function nearestToolName(unknownName: string, accepted: readonly string[]): string | undefined {
  const key = normalise(unknownName)
  if (!key) return undefined
  let best: string | undefined
  let bestDistance = 3
  let tied = false
  for (const candidate of accepted) {
    if (candidate === unknownName) continue
    const distance = editDistance(key, normalise(candidate))
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
      tied = false
    } else if (distance === bestDistance) {
      tied = true
    }
  }
  return tied ? undefined : best
}

export function unknownScriptToolMessage(unknownName: string, available: readonly string[]): string {
  const shown = unknownName.slice(0, 80)
  const nearest = nearestToolName(shown, available)
  return `Unknown tool '${shown}'. ${nearest ? `Did you mean '${nearest}'?` : `Find the operation with ${CODE_SEARCH_TOOL_NAME}.`}`
}

function discoveryAdvice(advertised: readonly string[]): string {
  if (advertised.includes(SEARCH_TOOLS_NAME)) return `refresh tools/list or search it with ${SEARCH_TOOLS_NAME} and ${DESCRIBE_TOOL_NAME}`
  if (advertised[0] === CODE_SEARCH_TOOL_NAME) return `find the operation with ${CODE_SEARCH_TOOL_NAME}`
  return 'call tools/list for the available names'
}

export function unknownToolMessage(
  unknownName: string,
  advertised: readonly string[],
  hint: boolean
): string {
  const shown = unknownName || '(missing)'
  if (!hint) return `Unknown tool ${shown}. Refresh tools/list and choose an advertised tool name`
  const suggestion = nearestToolName(shown, advertised)
  const advice = discoveryAdvice(advertised)
  if (suggestion) return `Unknown tool ${shown}. Did you mean ${suggestion}? Tool names are snake_case; ${advice}.`
  const sample = [...advertised].sort()[0]
  const example = sample ? `, like ${sample}` : ''
  return `Unknown tool ${shown}. Tool names are snake_case${example}; ${advice}.`
}
