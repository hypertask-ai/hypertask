export const WAITING_ON_ME = /^\s*(?:(?:please\s+)?(?:(?:show|list|see|view|find|get|check|what\s+are)\s+(?:me\s+)?)?my\s+blockers|blockers)[\s.?!]*$|^\s*(?:who|what|which\s+(?:people|teammates))(?:['’]?s|\s+(?:is|are))\s+(?:still\s+)?(?:waiting\s+(?:on|for)|blocking)\s+(?:me|us)\b(?!.*\bchats?\b).*$/i
export const WAITING_ON_ME_INTENT = 'show latest inbox notifications'
const TICKET_NOUN = String.raw`(?:ticket|card|task|issue)`
export const BARE_PRIORITY = /^\s*(?:please\s+)?(?:(?:(?:this|it)(?:['’]s|\s+is)|(?:make|mark|set|flag)(?:\s+(?:this|it))?(?:\s+(?:as|to))?)\s+)?(?:urgent|critical|p[0-4]|(?:top|high|low)\s+priority)[\s.!]*$/i
export const UNDO_TICKET_DELETE = new RegExp(String.raw`^\s*(?:please\s+)?(?:(?:undo|reverse|revert)\s+(?:(?:a|the|this|that|my|our|last)\s+)*(?:delet(?:e|ing|ion)|trash(?:ing)?)(?:\s+of)?|undelete|untrash)(?:\s+(?:(?:a|an|the|this|that|my|our)\s+)?${TICKET_NOUN}s?)?[\s.!?]*$`, 'i')
export const MERGE_PULL_REQUEST = String.raw`(?:merge|squash(?:\s+and\s+merge)?)\s+(?:(?:a|an|the|this|that|my|our|open)\s+)*(?:pull\s+requests?|prs?)\b`
export const RECURRING_TICKET = String.raw`(?:(?:create|add|make|set\s*up|schedule|new)\s+)?(?:(?:a|an|the|this|that|my|our|new)\s+)*(?:recurring|repeating|recurrent)(?:\s+${TICKET_NOUN}s?)?[\s.!?]*$`
export const IMPORT_FROM_VENDOR = String.raw`(?:import|migrate|bring\s+in)\s+(?:(?:my|our|the|all|a|an|existing|${TICKET_NOUN}s?|boards?|projects?|data)\s+)*(?:from|out\s+of)\s+(?:(?:my|our|a|the)\s+)*`
export const UNARCHIVE_BOARD = /\b(?:un-?archive|(?:restore|recover|(?:bring|get)\s+back)(?=\s+(?:\w+\s+)?archived\b))\s+(?:(?:a|an|the|this|that|my|our|old|archived)\s+)*(?:board|project)s?\b(?!\s+(?:view|page|doc|section|column|ticket|card|task|issue)s?\b)/i
const DELETE_VERB = String.raw`(?:delet(?:e|ing)|remov(?:e|ing)|eras(?:e|ing)|trash|drop|disband|get(?:ting)?\s+rid\s+of)`
const DETERMINER = String.raw`(?:a|an|all|the|this|that|these|those|my|our|your|old|unused|wrong|duplicate|entire|whole)`
const PARENT_RECORD = String.raw`(?:(?:ticket|card|task|issue|comment|reply|message)(?:['’]?s)?|[a-z]\w*-\d+(?:['’]s)?)`
const DELETES = String.raw`\b${DELETE_VERB}\s+(?:(?:${DETERMINER}|${PARENT_RECORD}|uploaded|attached|board|workspace)\s+)*`
const TAKEN_OFF_A_RECORD = String.raw`(?!.*(?:\b(?:ticket|card|task|issue|comment|page|doc)s?\b|\b[a-z]\w*-\d+\b|\b(?:from|off)\s+(?:it|this|that|them)\b))`
export const REACTION = String.raw`(?:(?:add|put|leave|post|send|give|toggle|undo|clear|take\s+(?:back|off)|${DELETE_VERB})\s+(?:(?:${DETERMINER}|${PARENT_RECORD}|heart|thumbs?[\s-]?up|emoji)\s+)*(?:reactions?\b(?!\s+time)|emojis?\b(?=\s+(?:from|on|to|off)\b.*\b(?:comment|reply|message)s?\b))|un-?react\b|react\s+(?:to|with|on)\b)`
export const DELETE_TEAM = String.raw`${DELETES}(?:team|workspace)s?\b(?!\s+(?:member|mate|person|people|user|view|report|label|tag|board|project|webhook|draft|skill|file|section|column|agent|token|key|chat)s?\b)${TAKEN_OFF_A_RECORD}`
export const DELETE_LABEL = String.raw`${DELETES}(?:label|tag)s?\b${TAKEN_OFF_A_RECORD}`
export const TRANSFER_BOARD = String.raw`(?:transfer|change|give(?:\s+away)?|hand(?:\s+over)?|pass|switch|reassign)\s+(?:(?:${DETERMINER}|board|project|team|workspace)(?:['’]s)?\s+)*(?:ownership\b|(?:board|project|team|workspace)(?:['’]s)?\s+owner\b|owner\s+(?:of|on|for)\s+(?:${DETERMINER}\s+)*(?:board|project|team|workspace)\b)(?!.*(?:\b(?:ticket|card|task|issue)s?\b|\b[a-z]\w*-\d+\b))`
export const DELETE_ATTACHMENT = String.raw`${DELETES}(?:attachment|file|image|screenshot|picture|photo|upload)s?\b`
export const DELETE_COMMENT = String.raw`${DELETES}(?:comment|reply|replies)s?\b(?!\s+(?:draft|pin|star|bookmark)s?\b)`
