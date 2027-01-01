export const WAITING_ON_ME = /^\s*(?:(?:please\s+)?(?:(?:show|list|see|view|find|get|check|what\s+are)\s+(?:me\s+)?)?my\s+blockers|blockers)[\s.?!]*$|^\s*(?:who|what|which\s+(?:people|teammates))(?:['’]?s|\s+(?:is|are))\s+(?:still\s+)?(?:waiting\s+(?:on|for)|blocking)\s+(?:me|us)\b(?!.*\bchats?\b).*$/i
export const WAITING_ON_ME_INTENT = 'show latest inbox notifications'
const TICKET_NOUN = String.raw`(?:ticket|card|task|issue)`
export const BARE_PRIORITY = /^\s*(?:please\s+)?(?:(?:(?:this|it)(?:['’]s|\s+is)|(?:make|mark|set|flag)(?:\s+(?:this|it))?(?:\s+(?:as|to))?)\s+)?(?:urgent|critical|p[0-4]|(?:top|high|low)\s+priority)[\s.!]*$/i
export const UNDO_TICKET_DELETE = new RegExp(String.raw`^\s*(?:please\s+)?(?:(?:undo|reverse|revert)\s+(?:(?:a|the|this|that|my|our|last)\s+)*(?:delet(?:e|ing|ion)|trash(?:ing)?)(?:\s+of)?|undelete|untrash)(?:\s+(?:(?:a|an|the|this|that|my|our)\s+)?${TICKET_NOUN}s?)?[\s.!?]*$`, 'i')
export const MERGE_PULL_REQUEST = String.raw`(?:merge|squash(?:\s+and\s+merge)?)\s+(?:(?:a|an|the|this|that|my|our|open)\s+)*(?:pull\s+requests?|prs?)\b`
export const RECURRING_TICKET = String.raw`(?:(?:create|add|make|set\s*up|schedule|new)\s+)?(?:(?:a|an|the|this|that|my|our|new)\s+)*(?:recurring|repeating|recurrent)(?:\s+${TICKET_NOUN}s?)?[\s.!?]*$`
export const IMPORT_FROM_VENDOR = String.raw`(?:import|migrate|bring\s+in)\s+(?:(?:my|our|the|all|a|an|existing|${TICKET_NOUN}s?|boards?|projects?|data)\s+)*(?:from|out\s+of)\s+(?:(?:my|our|a|the)\s+)*`
