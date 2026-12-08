import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// A file the lint gate does not read looks the same as a clean one, so these
// cases judge what the gate looks at and not what it found: a new directory or
// extension that `lintFilePatterns`, `eslint.config.js` or the e2e `tsconfig`
// does not reach fails here.
const root = process.cwd();

/** Dependencies, build output, native projects and tooling, whose TypeScript is not judged. */
const NOT_SOURCE = new Set([
  '.angular',
  '.claude',
  '.git',
  'android',
  'artifacts',
  'coverage',
  'dist',
  'ios',
  'node_modules',
  'playwright-report',
  'test-results',
]);

/** TypeScript the lint target leaves out on purpose, each file with its reason. */
const UNLINTED = new Map<string, string>([]);

/**
 * The files a commit could carry, untracked ones included. A walk of the disk
 * would also judge what tools write into ignored trees such as `.remember/`,
 * which CI never sees.
 */
function walk(): string[] {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  );
  return listed
    .split('\0')
    .filter((file) => /\.(ts|mts|cts)$/.test(file))
    .filter((file) => !file.split('/').some((segment) => NOT_SOURCE.has(segment)))
    .filter((file) => existsSync(join(root, file)));
}

/** The glob shapes `lintFilePatterns` and the tsconfig use: `**`, `*`, and literal text. */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .split('**/')
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
    .join('(?:.*/)?');
  return new RegExp(`^${body}$`);
}

function matchesAny(patterns: readonly string[], file: string): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(file));
}

function lintPatterns(): string[] {
  const angular = JSON.parse(readFileSync(join(root, 'angular.json'), 'utf8')) as {
    projects: Record<string, { architect: { lint: { options: { lintFilePatterns: string[] } } } }>;
  };
  const patterns = Object.values(angular.projects).flatMap(
    (project) => project.architect.lint.options.lintFilePatterns,
  );
  expect(patterns.length, 'angular.json names no lint target').toBeGreaterThan(0);
  return patterns;
}

describe('the lint target', () => {
  const files = walk();

  it('finds the trees it is meant to judge', () => {
    // A walk that found nothing would pass every test below.
    expect(files.some((file) => file.startsWith('src/app/'))).toBe(true);
    expect(files.some((file) => file.startsWith('e2e/'))).toBe(true);
    expect(files).toContain('playwright.config.ts');
  });

  it('reads every TypeScript file in the repository, or says why not', () => {
    const patterns = lintPatterns();
    const outside = files.filter((file) => !matchesAny(patterns, file) && !UNLINTED.has(file));
    expect(outside, 'TypeScript no lint pattern reaches').toEqual([]);
  });

  it('gives every file it reads an ESLint configuration', async () => {
    const eslint = new ESLint({ cwd: root });
    const patterns = lintPatterns();
    const read = files.filter((file) => matchesAny(patterns, file));
    const configs = await Promise.all(read.map((file) => eslint.calculateConfigForFile(file)));
    // `undefined` is ESLint's "no configuration matched": the file is ignored, not clean.
    const unconfigured = read.filter((_, index) => configs[index] === undefined);
    expect(unconfigured, 'files ESLint ignores for want of a configuration').toEqual([]);
  }, 60_000);

  it('bounds the length of every file it reads, but for those still over the limit', async () => {
    const eslint = new ESLint({ cwd: root });
    const patterns = lintPatterns();
    const read = files.filter((file) => matchesAny(patterns, file));
    const rules = await Promise.all(
      read.map(async (file) => {
        const rule = (await eslint.calculateConfigForFile(file))?.rules?.['max-lines'];
        return Array.isArray(rule) ? rule : [0];
      }),
    );
    const isOff = ([severity]: readonly unknown[]): boolean => severity === 0;
    const bound = rules.find((rule) => !isOff(rule));
    expect(bound).toEqual([2, { max: 400, skipBlankLines: true, skipComments: true }]);

    // An exemption left on a file within the limit would let it grow back, so
    // each exempt file has to break the rule.
    const exempt = read.filter((_, index) => isOff(rules[index]));
    const strict = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        linterOptions: { reportUnusedDisableDirectives: 'off' },
        rules: { 'max-lines': ['error', bound?.[1]] },
      },
    });
    const results = exempt.length > 0 ? await strict.lintFiles(exempt) : [];
    const within = results
      .filter(({ messages }) => !messages.some(({ ruleId }) => ruleId === 'max-lines'))
      .map(({ filePath }) => relative(root, filePath));
    expect(within, 'files exempt from max-lines that no longer need to be').toEqual([]);
  }, 60_000);

  it('type-checks everything under e2e/, and the lint script runs that check', () => {
    const tsconfig = JSON.parse(
      readFileSync(join(root, 'e2e/tsconfig.json'), 'utf8').replace(/^\s*\/\*[\s\S]*?\*\//, ''),
    ) as { include: string[] };
    // Its patterns are relative to e2e/, so judge each file by its path there.
    const e2e = files.filter((file) => file.startsWith('e2e/'));
    expect(e2e.length).toBeGreaterThan(0);
    const inside = e2e.map((file) => file.slice('e2e/'.length));
    expect(inside.filter((file) => !matchesAny(tsconfig.include, `./${file}`))).toEqual([]);

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['lint']).toContain('tsc -p e2e/tsconfig.json');
  });
});
