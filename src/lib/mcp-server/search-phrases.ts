export const WAITING_ON_ME = /^\s*(?:who|what|which\s+(?:people|teammates))(?:['’]?s|\s+(?:is|are))\s+(?:still\s+)?waiting\s+(?:on|for)\s+(?:me|us)\b(?!.*\bchats?\b).*$/i
export const WAITING_ON_ME_INTENT = 'show latest inbox notifications'

export const AGENT_ACTIVITY = /\b(?:log|record|post|save|write|leave|add)\s+(?:(?:a|an|the|this|that|my|our|your|agent|runner|current|git|work|private|status|new)\s+){0,4}(?:progress|claims?|hand-?offs?|branch(?:es)?|commits?|agent\s+(?:activity|logs?|notes?|status))\b.*$/i
export const AGENT_ACTIVITY_INTENT = 'add comment'
