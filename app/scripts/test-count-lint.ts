const countTokenPattern = /<!--count:([a-z0-9-]+)-->/g;
const numericTestCountPattern = /\b\d+\s+test files?\b/i;
const numericTestCountAllowlist = ['app/tasks/'];

export const collectTestCountProblems = (files: ReadonlyMap<string, string>): string[] => {
  const problems: string[] = [];
  for (const [rel, text] of files) {
    for (const match of text.matchAll(countTokenPattern)) {
      problems.push(
        `[count] ${rel} stores a number in count:${match[1] ?? ''}; name the command that prints it instead`,
      );
    }
    if (numericTestCountAllowlist.some((prefix) => rel.startsWith(prefix))) continue;
    if (numericTestCountPattern.test(text)) {
      problems.push(
        `[count] ${rel} states a number of test files; leave the number out, and for the current total name the command that lists them (pnpm exec vitest list --filesOnly)`,
      );
    }
  }
  return problems;
};
