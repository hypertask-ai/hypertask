const NAME_PATTERN = "--test-name-pattern";
const FOCUSED_EXAMPLE = `npm run test:file -- tests/example.test.cjs ${NAME_PATTERN}="case name"`;
const CASE_RESULT = /^\s*(?:not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?$/;

export function parseSelection(argv, npmPattern) {
  const files = [];
  const namePatterns = [];
  const problems = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg.startsWith(`${NAME_PATTERN}=`)) {
      namePatterns.push(arg.slice(NAME_PATTERN.length + 1));
    } else if (arg === NAME_PATTERN) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        problems.push(`${NAME_PATTERN} needs a pattern, as in ${FOCUSED_EXAMPLE}`);
        continue;
      }
      namePatterns.push(value);
      index++;
    } else if (arg.startsWith("-")) {
      problems.push(`Unknown option ${arg}. Select files by path and cases with ${NAME_PATTERN}, as in ${FOCUSED_EXAMPLE}`);
    } else {
      files.push(arg);
    }
  }
  if (npmPattern === "true") {
    problems.push(`npm read ${NAME_PATTERN} as its own option and dropped the pattern. Pass it after --, as in ${FOCUSED_EXAMPLE}`);
  } else if (npmPattern !== undefined) {
    namePatterns.push(npmPattern);
  }
  if (namePatterns.some((pattern) => pattern === "")) problems.push(`${NAME_PATTERN} needs a non-empty pattern.`);
  if (namePatterns.length > 0 && files.length === 0) {
    problems.push(`${NAME_PATTERN} needs the test file that holds the case, as in ${FOCUSED_EXAMPLE}`);
  }
  return { files, namePatterns, problems };
}

export function countMatchedCases(tap, files) {
  let matched = 0;
  for (const line of tap.split("\n")) {
    const result = CASE_RESULT.exec(line);
    if (result && result[2] !== "SKIP" && !files.includes(result[1])) matched++;
  }
  return matched;
}
