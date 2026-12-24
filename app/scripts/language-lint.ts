import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { extname, join } from 'node:path';

import ts from 'typescript';

const polishDiacritics = /[\u0105\u0107\u0119\u0142\u0144\u00f3\u015b\u017a\u017c\u0104\u0106\u0118\u0141\u0143\u00d3\u015a\u0179\u017b]/;
const skippedExtensions = new Set([
  '.avif',
  '.gif',
  '.ico',
  '.jpeg',
  '.jpg',
  '.lock',
  '.pdf',
  '.png',
  '.webp',
  '.woff',
  '.woff2',
]);
const skippedFiles = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']);
const legalPhrases = [
  'ustawy o podatku od towarów i usług',
];

const codeExtensions = new Set(['.cjs', '.cts', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx']);
const productNames = ['paczkomat'];
const minimumPhraseWords = 2;
const minimumPhraseLetters = 7;
const minimumWordsMatchedInsideSentence = 3;

const dictionaryPhraseCriteria = [
  'A string literal, template literal text or JSX text must not equal or contain a phrase from a Polish dictionary (pl.ts, *.pl.ts).',
  'Phrases are the static parts of dictionary values, split at interpolations, line breaks and HTML tags; *.expected.pl.ts files hold test results and supply none.',
  `A phrase counts when it has no Polish diacritics (those are reported on their own), at least ${String(minimumPhraseWords)} words and ${String(minimumPhraseLetters)} letters,`,
  '  and a word of three or more letters that no English dictionary (en.ts, *.en.ts) uses and that is not a product name.',
  `A phrase shorter than ${String(minimumWordsMatchedInsideSentence)} words counts only when no other word stands directly before or after it.`,
];

const isAllowedFile = (path: string): boolean =>
  path === 'CLA.md' ||
  path === 'app/docs/terminology-glossary.md' ||
  path === 'app/core/domain/slug.ts' ||
  path === 'app/apps/web/src/i18n/pl.ts' ||
  path.endsWith('.pl.ts') ||
  path.startsWith('app/adapters/invoicing/xsd/') ||
  path.startsWith('app/drizzle/') && path.endsWith('.sql') ||
  path === 'app/adapters/invoicing/ksef-pdf.ts';

const isPolishDictionary = (path: string): boolean =>
  (path === 'app/apps/web/src/i18n/pl.ts' || path.endsWith('.pl.ts')) && !path.endsWith('.expected.pl.ts');

const isEnglishDictionary = (path: string): boolean =>
  path === 'app/apps/web/src/i18n/en.ts' || path.endsWith('.en.ts');

const stripAllowedPhrases = (line: string): string =>
  legalPhrases.reduce((current, phrase) => current.replaceAll(phrase, ''), line);

interface TextLiteral {
  key: string;
  text: string;
  node: ts.Node;
}

const isTextNode = (node: ts.Node): node is ts.StringLiteralLike | ts.TemplateLiteralToken | ts.JsxText =>
  ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node);

const textLiterals = (sourceFile: ts.SourceFile): TextLiteral[] => {
  const literals: TextLiteral[] = [];
  const visit = (node: ts.Node, key: string): void => {
    if (ts.isImportDeclaration(node)) return;
    if (isTextNode(node)) literals.push({ key, text: node.text, node });
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer) {
      const name = ts.isStringLiteral(node.name) ? node.name.text : node.name.getText(sourceFile);
      visit(node.name, key);
      visit(node.initializer, key === '' ? name : `${key}.${name}`);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, key));
  };
  visit(sourceFile, '');
  return literals;
};

const parse = (path: string, contents: string): ts.SourceFile =>
  ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true);

const lowerCaseWords = (text: string): string[] => text.toLowerCase().match(/\p{L}+/gu) ?? [];

const staticParts = (text: string): string[] =>
  text
    .split(/\n|<[^>]*>|\{\w+\}/)
    .map((part) => part.replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));

interface DictionaryPhrase {
  text: string;
  polishWord: string;
  pattern: RegExp;
  references: Set<string>;
}

const phrasePattern = (words: readonly string[]): RegExp => {
  const phrase = words.map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('\\s+');
  return words.length < minimumWordsMatchedInsideSentence
    ? new RegExp(`(?<![\\p{L}\\p{N}]|\\p{L}\\s+)${phrase}(?![\\p{L}\\p{N}]|\\s+\\p{L})`, 'u')
    : new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, 'u');
};

const toDictionaryPhrase = (text: string, neutralWords: ReadonlySet<string>): DictionaryPhrase | null => {
  if (polishDiacritics.test(text)) return null;
  const tokens = text.split(' ');
  if (tokens.filter((token) => /\p{L}/u.test(token)).length < minimumPhraseWords) return null;
  if (text.replace(/\P{L}/gu, '').length < minimumPhraseLetters) return null;
  const polishWord = lowerCaseWords(text).find((word) => word.length >= 3 && !neutralWords.has(word));
  return polishWord === undefined
    ? null
    : { text, polishWord, pattern: phrasePattern(tokens), references: new Set() };
};

const dictionaryPhrases = (files: readonly string[], read: (file: string) => string): DictionaryPhrase[] => {
  const literalsOf = (file: string): TextLiteral[] => textLiterals(parse(file, read(file)));
  const neutralWords = new Set([
    ...productNames,
    ...files.filter(isEnglishDictionary).flatMap(literalsOf).flatMap(({ text }) => lowerCaseWords(text)),
  ]);
  const phrases = new Map<string, DictionaryPhrase>();
  for (const file of files.filter(isPolishDictionary)) {
    for (const { key, text } of literalsOf(file)) {
      for (const part of staticParts(text)) {
        const phrase = phrases.get(part) ?? toDictionaryPhrase(part, neutralWords);
        if (phrase === null) continue;
        phrase.references.add(`${key} in ${file}`);
        phrases.set(part, phrase);
      }
    }
  }
  return [...phrases.values()];
};

const wordsAndEscapes = /\\[nrt]|[A-Za-z]{3,}/g;

const phrasesPossiblyIn = (
  contents: string,
  phrasesByPolishWord: ReadonlyMap<string, readonly DictionaryPhrase[]>,
): DictionaryPhrase[] =>
  [...new Set(contents.match(wordsAndEscapes))].flatMap((word) => phrasesByPolishWord.get(word.toLowerCase()) ?? []);

const phraseProblems = (file: string, contents: string, candidates: readonly DictionaryPhrase[]): string[] => {
  const sourceFile = parse(file, contents);
  return textLiterals(sourceFile).flatMap(({ text, node }) => {
    const checkedText = stripAllowedPhrases(text);
    const matches = candidates.filter(({ pattern }) => pattern.test(checkedText));
    return matches
      .filter((match) => !matches.some((other) => other !== match && other.text.includes(match.text)))
      .map((match) => {
        const offset = Math.max(0, node.getText(sourceFile).search(match.pattern));
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile) + offset);
        return `${file}:${String(line + 1)}: Polish phrase "${match.text}" outside language allowlist; reference ${[...match.references].join(' or ')}`;
      });
  });
};

const diacriticProblems = (file: string, contents: string): string[] =>
  polishDiacritics.test(contents)
    ? contents.split(/\r?\n/).flatMap((line, index) =>
      polishDiacritics.test(stripAllowedPhrases(line))
        ? [`${file}:${String(index + 1)}: Polish diacritic outside language allowlist`]
        : [])
    : [];

export const lintLanguage = (repoRoot: string): { problems: string[]; trackedFileCount: number } => {
  const trackedFiles = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\0')
    .filter((entry) => entry.length > 0);
  const read = (file: string): string => readFileSync(join(repoRoot, file), 'utf8');
  const phrasesByPolishWord = new Map<string, DictionaryPhrase[]>();
  for (const phrase of dictionaryPhrases(trackedFiles, read)) {
    phrasesByPolishWord.set(phrase.polishWord, [...(phrasesByPolishWord.get(phrase.polishWord) ?? []), phrase]);
  }

  const problems = trackedFiles
    .filter((file) => !isAllowedFile(file))
    .filter((file) => !skippedFiles.has(file))
    .filter((file) => !skippedExtensions.has(extname(file).toLowerCase()))
    .flatMap((file) => {
      const contents = read(file);
      const candidates = codeExtensions.has(extname(file).toLowerCase())
        ? phrasesPossiblyIn(contents, phrasesByPolishWord)
        : [];
      return [
        ...diacriticProblems(file, contents),
        ...(candidates.length === 0 ? [] : phraseProblems(file, contents, candidates)),
      ];
    });
  return { problems, trackedFileCount: trackedFiles.length };
};

const isRunAsScript =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(import.meta.filename);

if (isRunAsScript) {
  const { problems, trackedFileCount } = lintLanguage(join(import.meta.dirname, '..', '..'));
  if (problems.length > 0) {
    process.stderr.write(`language-lint: ${String(problems.length)} issue(s)\n`);
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    process.stderr.write(`\n${dictionaryPhraseCriteria.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write(`language-lint: OK — ${String(trackedFileCount)} tracked file(s)\n`);
}
