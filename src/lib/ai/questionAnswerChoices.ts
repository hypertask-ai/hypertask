export const MIN_ANSWER_CHOICES = 2;
export const MAX_ANSWER_CHOICES = 4;
const MAX_ANSWER_LENGTH = 80;

const OPENING_MARKUP = new Set(["*", "_", "\"", "'", "\u201c", "\u2018", "("]);
const CLOSING_MARKUP = new Set(["*", "_", "\"", "'", "\u201d", "\u2019", ")"]);
const INFORMATIONAL_STARTS = new Set(["what", "why", "how", "when", "where", "who", "whose"]);

const YES_NO_PREFIXES = [
  "should i", "should we", "should this", "should it", "should that",
  "shall i", "shall we", "can i", "can we", "may i",
  "do you want", "did you want", "would you like", "want me to", "want me",
  "is it okay", "is it ok", "is that okay", "is that ok", "is this okay", "is this ok",
  "are you okay", "are you ok", "are you happy", "are you sure",
  "would that work", "does that work", "is that right", "is this right",
  "okay to", "ok to",
];

const CHOICE_PREAMBLES = [
  "do you want me to", "would you like me to", "do you want to", "would you like to",
  "which one do you prefer", "which option do you prefer", "which do you prefer",
  "which would you prefer", "which should i choose", "which should i use", "which do you want",
  "would you rather", "would you prefer", "do you prefer",
  "should i", "should we", "shall i", "shall we", "can i", "may i",
  "want me to", "do you want", "would you like", "is it", "is this",
  "are we", "do we", "would you", "could you",
];

function isSpaceChar(char: string): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v";
}

function isBoundary(char: string | undefined): boolean {
  return char === undefined || isSpaceChar(char) || char === "," || char === ":" || char === ";" || char === "?" || char === "." || char === "!" || char === "-";
}

function startsWithIgnoreCase(value: string, prefix: string): boolean {
  return value.length >= prefix.length && value.slice(0, prefix.length).toLowerCase() === prefix;
}

function stripListMarker(line: string): string | null {
  if (!line) return null;
  const first = line[0];
  if ((first === "-" || first === "\u2022") && (line.length === 1 || isSpaceChar(line[1]))) {
    return line.slice(1).trim() || null;
  }
  if (first === "*" && line.length > 1 && isSpaceChar(line[1])) {
    return line.slice(1).trim() || null;
  }
  let index = 0;
  while (index < line.length) {
    const code = line.charCodeAt(index);
    if (code < 48 || code > 57) break;
    index += 1;
  }
  if (index === 0 || index >= line.length) return null;
  const separator = line[index];
  if (separator !== "." && separator !== ")") return null;
  if (index + 1 < line.length && !isSpaceChar(line[index + 1])) return null;
  return line.slice(index + 1).trim() || null;
}

function stripExplicitOption(line: string): string | null {
  let value = line.trim();
  const marker = stripListMarker(value);
  if (marker !== null) value = marker;
  if (!startsWithIgnoreCase(value, "option")) return null;
  if (value.length <= 6 || !isSpaceChar(value[6])) return null;
  let index = 7;
  while (index < value.length && isSpaceChar(value[index])) index += 1;
  if (index >= value.length) return null;
  const letter = value[index];
  const code = letter.charCodeAt(0);
  const isAsciiLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  if (!isAsciiLetter) return null;
  const after = value[index + 1];
  if (after !== undefined && !isSpaceChar(after) && after !== ":" && after !== "-" && after !== "." && after !== ")") return null;
  return value;
}

function cleanChoice(text: string): string | null {
  let value = text.trim();
  for (;;) {
    if (value.length > 4 && ((value.startsWith("**") && value.endsWith("**")) || (value.startsWith("__") && value.endsWith("__")))) {
      value = value.slice(2, -2).trim();
      continue;
    }
    if (value.length > 2 && value.startsWith("`") && value.endsWith("`")) {
      value = value.slice(1, -1).trim();
      continue;
    }
    break;
  }
  while (value.length > 0 && value[value.length - 1] === ";") value = value.slice(0, -1).trimEnd();
  if (!value || value.length > MAX_ANSWER_LENGTH) return null;
  return value;
}

function parseOptionLine(line: string): string | null {
  const explicit = stripExplicitOption(line);
  if (explicit !== null) return cleanChoice(explicit);
  const marker = stripListMarker(line);
  if (marker !== null) return cleanChoice(marker);
  return null;
}

const CHOICE_REQUEST = /\b(choose|pick|select)\b/i;
const CHOICE_QUESTION = /\b(choices?|options?|approaches?|alternatives?)\b/i;

function isExplicitOptionLine(line: string): boolean {
  const marker = stripListMarker(line) ?? line.trim();
  return stripExplicitOption(line) !== null || /^[A-Za-z][).:-]\s+\S/.test(marker);
}

function listAnswersFinalQuestion(lines: string[], start: number, endExclusive: number, questionLine: string): boolean {
  const question = cleanQuestion(questionLine).toLowerCase();
  if (startsWithIgnoreCase(question, "which") && isBoundary(question[5])) return true;
  if (startsWithIgnoreCase(question, "what") && isBoundary(question[4]) && CHOICE_QUESTION.test(question)) return true;
  if (CHOICE_QUESTION.test(question) && /\b(which|what|prefer|want|choose|pick)\b/.test(question)) return true;
  let lead = start - 1;
  while (lead >= 0 && lines[lead] === "") lead -= 1;
  return (lead >= 0 && CHOICE_REQUEST.test(lines[lead])) ||
    lines.slice(start, endExclusive).some((line) => line !== "" && isExplicitOptionLine(line));
}

function trailingOptionBlock(lines: string[], endExclusive: number): { choices: string[]; start: number } {
  let index = endExclusive - 1;
  while (index >= 0 && lines[index] === "") index -= 1;
  const reversed: string[] = [];
  let firstOption = index + 1;
  while (index >= 0) {
    if (lines[index] === "") {
      let previous = index - 1;
      while (previous >= 0 && lines[previous] === "") previous -= 1;
      if (previous >= 0 && parseOptionLine(lines[previous]) !== null) {
        index = previous;
        continue;
      }
      break;
    }
    const parsed = parseOptionLine(lines[index]);
    if (parsed === null) break;
    reversed.push(parsed);
    firstOption = index;
    index -= 1;
  }
  reversed.reverse();
  return { choices: reversed.slice(0, MAX_ANSWER_CHOICES), start: firstOption };
}

function isQuestionLine(line: string): boolean {
  if (!line) return false;
  let end = line.length;
  while (end > 0 && CLOSING_MARKUP.has(line[end - 1])) end -= 1;
  while (end > 0 && isSpaceChar(line[end - 1])) end -= 1;
  return end > 0 && line[end - 1] === "?";
}

function cleanQuestion(line: string): string {
  let text = line.trim();
  const marker = stripListMarker(text);
  if (marker !== null) text = marker;
  let start = 0;
  while (start < text.length && OPENING_MARKUP.has(text[start])) start += 1;
  let end = text.length;
  while (end > start && CLOSING_MARKUP.has(text[end - 1])) end -= 1;
  return text.slice(start, end).trim();
}

function trimQuestionEnding(question: string): string {
  let body = question.trim();
  while (body.length > 0) {
    const last = body[body.length - 1];
    if (last === "?" || last === "." || last === "!" || last === ":" || last === "," || isSpaceChar(last)) body = body.slice(0, -1);
    else break;
  }
  return body.trim();
}

function trimChoicePhrase(value: string): string {
  let text = value.trim();
  let start = 0;
  while (start < text.length && (OPENING_MARKUP.has(text[start]) || text[start] === "," || text[start] === ":" || text[start] === ";")) start += 1;
  let end = text.length;
  while (end > start && (CLOSING_MARKUP.has(text[end - 1]) || text[end - 1] === "," || text[end - 1] === "." || text[end - 1] === ";" || text[end - 1] === ":" || text[end - 1] === "?" || text[end - 1] === "!")) end -= 1;
  return text.slice(start, end).trim();
}

function stripChoicePreamble(question: string): string {
  const lower = question.toLowerCase();
  for (const prefix of CHOICE_PREAMBLES) {
    if (!lower.startsWith(prefix)) continue;
    if (isBoundary(lower[prefix.length])) return question.slice(prefix.length).trimStart();
  }
  if (lower.startsWith("which") && isBoundary(lower[5])) return question.slice(5).trimStart();
  return question;
}

function eitherOrChoices(question: string): string[] {
  const lowerQuestion = question.toLowerCase();
  let firstWordEnd = 0;
  while (firstWordEnd < lowerQuestion.length && !isSpaceChar(lowerQuestion[firstWordEnd]) && lowerQuestion[firstWordEnd] !== ":") firstWordEnd += 1;
  const firstWord = lowerQuestion.slice(0, firstWordEnd);
  if (INFORMATIONAL_STARTS.has(firstWord) && firstWord !== "which") return [];
  let body = stripChoicePreamble(question);
  while (body.length > 0 && (isSpaceChar(body[0]) || body[0] === ":" || body[0] === "," || body[0] === "-")) body = body.slice(1);
  if (startsWithIgnoreCase(body, "either ")) body = body.slice(7).trimStart();
  const lowerBody = body.toLowerCase();
  const parts: string[] = [];
  let start = 0;
  let found = false;
  for (;;) {
    const index = lowerBody.indexOf(" or ", start);
    if (index === -1) break;
    found = true;
    parts.push(body.slice(start, index));
    start = index + 4;
  }
  if (!found) return [];
  parts.push(body.slice(start));
  const choices = parts
    .map((part) => cleanChoice(trimChoicePhrase(part)))
    .filter((choice): choice is string => choice !== null);
  return choices.length >= MIN_ANSWER_CHOICES ? choices.slice(0, MAX_ANSWER_CHOICES) : [];
}

function isYesNoQuestion(question: string): boolean {
  const lower = question.toLowerCase();
  return YES_NO_PREFIXES.some((prefix) => lower.startsWith(prefix) && isBoundary(lower[prefix.length]));
}

export function extractQuestionAnswerChoices(content: string, streaming = false): string[] {
  if (streaming || typeof content !== "string" || content.length === 0) return [];
  const lines = content.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim());
  let lastIndex = lines.length - 1;
  while (lastIndex >= 0 && lines[lastIndex] === "") lastIndex -= 1;
  if (lastIndex < 0) return [];

  let questionLine = "";
  let choices: string[] = [];
  if (isQuestionLine(lines[lastIndex])) {
    questionLine = lines[lastIndex];
    const block = trailingOptionBlock(lines, lastIndex);
    if (block.choices.length >= MIN_ANSWER_CHOICES && listAnswersFinalQuestion(lines, block.start, lastIndex, questionLine)) choices = block.choices;
  } else {
    const block = trailingOptionBlock(lines, lastIndex + 1);
    if (block.choices.length < MIN_ANSWER_CHOICES) return [];
    let questionIndex = block.start - 1;
    while (questionIndex >= 0 && lines[questionIndex] === "") questionIndex -= 1;
    if (questionIndex < 0 || !isQuestionLine(lines[questionIndex])) return [];
    questionLine = lines[questionIndex];
    choices = block.choices;
  }
  if (choices.length >= MIN_ANSWER_CHOICES) return choices.slice(0, MAX_ANSWER_CHOICES);

  const question = trimQuestionEnding(cleanQuestion(questionLine));
  if (!question) return [];
  const eitherOr = eitherOrChoices(question);
  if (eitherOr.length >= MIN_ANSWER_CHOICES) return eitherOr;
  if (isYesNoQuestion(question)) return ["Yes", "No"];
  return [];
}
