import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Spec §3's boundaries, resolved on disk; where ESLint's rule disagrees, this
// is right. That rule matches text. Inside one feature it over-fires, on its own
// alias (`@features/products/x` in `products/`) and on `../sub/x`. It misses a
// bare `../cart`, every `import()` call, and core reaching a feature by a
// relative path.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

/**
 * Every module a file names as a string literal, in source order. Parsed, not
 * matched: a specifier in a comment or a string, as in the fixtures, is none.
 */
function importSpecifiers(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        found.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
      found.push(node.expression.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (argument && ts.isStringLiteralLike(argument)) found.push(argument.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      if (ts.isStringLiteral(node.argument.literal)) found.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const readImports = new Map<string, string[]>();

/**
 * A file's import specifiers, parsed once: the parse is nearly all these cases
 * cost. A fixture tree has a fresh root, so no two of its files share a path.
 */
function importsOf(file: string): string[] {
  let specifiers = readImports.get(file);
  if (specifiers === undefined) {
    specifiers = importSpecifiers(file, readFileSync(file, 'utf8'));
    readImports.set(file, specifiers);
  }
  return specifiers;
}

/**
 * Every file of a tree under the directory that holds it, a case each: one
 * case over the whole tree outgrows the test timeout on a loaded machine.
 */
function byDirectory(root: string): [string, string[]][] {
  const directories = new Map<string, string[]>();
  for (const file of walk(root)) {
    const name = relative(root, dirname(file)).replaceAll(sep, '/') || '.';
    directories.set(name, [...(directories.get(name) ?? []), file]);
  }
  return [...directories];
}

/** The feature an `@features` specifier names, or `undefined` for any other specifier. */
function aliasedFeature(specifier: string): string | undefined {
  if (specifier !== '@features' && !specifier.startsWith('@features/')) return undefined;
  return specifier.slice('@features/'.length).split('/')[0];
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir + sep);
}

/**
 * Every import that leaves its file's own feature: by the alias of another, or
 * by a relative path that resolves outside it, wherever that lands.
 */
function findFeatureBoundaryOffenders(featuresRoot: string, files = walk(featuresRoot)): string[] {
  const offenders: string[] = [];

  for (const file of files) {
    const owner = file.slice(featuresRoot.length + 1).split(/[\\/]/)[0];
    const ownerDir = join(featuresRoot, owner);

    for (const specifier of importsOf(file)) {
      const importedFeature = aliasedFeature(specifier);
      if (importedFeature !== undefined) {
        if (importedFeature !== owner) {
          offenders.push(`${file} imports @features/${importedFeature}`);
        }
        continue;
      }

      if (specifier.startsWith('.') && !isInside(resolve(dirname(file), specifier), ownerDir)) {
        offenders.push(`${file} imports '${specifier}' which resolves outside its own feature`);
      }
    }
  }

  return offenders;
}

/** Every import in core that names a feature by the alias, or by a path into one. */
function findCoreBoundaryOffenders(
  coreRoot: string,
  featuresRoot: string,
  files = walk(coreRoot),
): string[] {
  const offenders: string[] = [];

  for (const file of files) {
    for (const specifier of importsOf(file)) {
      if (aliasedFeature(specifier) !== undefined) {
        offenders.push(`${file} imports ${specifier}`);
      } else if (
        specifier.startsWith('.') &&
        isInside(resolve(dirname(file), specifier), featuresRoot)
      ) {
        offenders.push(`${file} imports '${specifier}' which resolves into a feature`);
      }
    }
  }

  return offenders;
}

interface CorePackage {
  /** Where its `public-api.ts` sits, under core. */
  readonly dir: string;
  /** The directories it holds whole, every file but a spec and its test support. */
  readonly areas: readonly string[];
  /** The single files it holds beside them. */
  readonly files: readonly string[];
  /** The sibling packages it declares. */
  readonly uses: readonly string[];
}

const CORE_PACKAGE: CorePackage = {
  dir: '',
  areas: ['api', 'commands', 'errors', 'log', 'network'],
  // The rest of `config/` is the application's: its values and its service worker.
  files: ['config/environment.model.ts', 'config/environment.token.ts', 'config/gateway-url.ts'],
  uses: [],
};
const AUTH_PACKAGE: CorePackage = {
  dir: 'auth',
  areas: ['auth'],
  files: [],
  uses: ['@alexander-shamray/blueprint-core'],
};
const ASSISTANT_PACKAGE: CorePackage = { ...AUTH_PACKAGE, dir: 'assistant', areas: ['assistant'] };

/** A spec, or a file under `testing/`: beside packaged code and in no package. */
function isTestSupport(file: string): boolean {
  return file.endsWith('.spec.ts') || file.includes(`${sep}testing${sep}`);
}

/**
 * Follows a package from its entry through its own files, and names each
 * import a consumer could not resolve: an alias, a file the package does not
 * hold, or a sibling package it does not declare.
 */
function readPackage(
  coreRoot: string,
  { dir, areas, files, uses }: CorePackage,
): { reached: Set<string>; offenders: string[] } {
  const entry = join(coreRoot, dir, 'public-api.ts');
  const held = files.map((file) => join(coreRoot, file));
  const holds = (file: string): boolean =>
    held.includes(file) ||
    (!isTestSupport(file) && areas.some((area) => isInside(file, join(coreRoot, area))));
  const reached = new Set<string>();
  const offenders: string[] = [];
  const pending = [entry];

  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    for (const specifier of importsOf(file)) {
      if (specifier.startsWith('.')) {
        const target = `${resolve(dirname(file), specifier)}.ts`;
        if (holds(target)) pending.push(target);
        else offenders.push(`${file} imports '${specifier}' which its package does not hold`);
      } else if (
        /^@(?:core|shared|features)(?:\/|$)/.test(specifier) ||
        (specifier.startsWith('@alexander-shamray/') && !uses.includes(specifier))
      ) {
        offenders.push(`${file} imports ${specifier}`);
      }
    }
  }
  return { reached, offenders };
}

describe('import boundaries', () => {
  const appRoot = join(process.cwd(), 'src', 'app');
  const realCore = join(appRoot, 'core');
  const realFeatures = join(appRoot, 'features');

  it.each(byDirectory(realFeatures))(
    'no feature imports another feature (real src/app/features tree, %s)',
    (_directory, files) => {
      expect(findFeatureBoundaryOffenders(realFeatures, files)).toEqual([]);
    },
  );

  it.each(byDirectory(realCore))(
    'core imports no feature (real src/app/core tree, %s)',
    (_directory, files) => {
      expect(findCoreBoundaryOffenders(realCore, realFeatures, files)).toEqual([]);
    },
  );

  describe.each([
    ['core', CORE_PACKAGE],
    ['auth', AUTH_PACKAGE],
    ['assistant', ASSISTANT_PACKAGE],
  ])('the %s package', (_name, corePackage) => {
    const coreRoot = join(appRoot, 'core');

    it('reaches nothing a consumer could not resolve', () => {
      expect(readPackage(coreRoot, corePackage).offenders).toEqual([]);
    });

    it('reaches every file it holds, so a new one is exported or used', () => {
      const { reached } = readPackage(coreRoot, corePackage);
      const held = [
        ...corePackage.files.map((file) => join(coreRoot, file)),
        ...corePackage.areas
          .flatMap((area) => walk(join(coreRoot, area)))
          .filter((file) => !isTestSupport(file)),
      ];

      expect(held.length).toBeGreaterThan(0);
      expect(held.filter((file) => !reached.has(file))).toEqual([]);
    });
  });

  it.each([realCore, realFeatures])('is not vacuous: it reads the imports of %s', (root) => {
    const files = byDirectory(root).flatMap(([, held]) => held);

    expect(files.sort()).toEqual(walk(root).sort());
    expect(files.flatMap(importsOf).length).toBeGreaterThan(100);
  });

  it('reads every way a module is named, and nothing in a comment or a string', () => {
    const sample = [
      "import { a } from './a';",
      "import './b';",
      "export { c } from './c';",
      "export * from './d';",
      "import e = require('./e');",
      "const f = await import('./f');",
      "let g: import('./g').G;",
      "// import { h } from './h';",
      'const i = "import { i } from \'./i\'";',
    ].join('\n');

    expect(importSpecifiers('sample.ts', sample)).toEqual([
      './a',
      './b',
      './c',
      './d',
      './e',
      './f',
      './g',
    ]);
  });

  describe('relative-import escapes (fixture tree)', () => {
    let fixtureRoot: string;

    beforeEach(() => {
      fixtureRoot = mkdtempSync(join(tmpdir(), 'boundary-fixture-'));
    });

    afterEach(() => {
      rmSync(fixtureRoot, { recursive: true, force: true });
    });

    it('flags a bare relative import that escapes to a sibling feature', () => {
      mkdirSync(join(fixtureRoot, 'products'), { recursive: true });
      mkdirSync(join(fixtureRoot, 'cart'), { recursive: true });
      writeFileSync(join(fixtureRoot, 'cart', 'index.ts'), `export const x = 1;\n`);
      writeFileSync(
        join(fixtureRoot, 'products', 'index.ts'),
        `import { x } from '../cart';\nexport { x };\n`,
      );

      const offenders = findFeatureBoundaryOffenders(fixtureRoot);

      expect(offenders).toEqual([
        `${join(fixtureRoot, 'products', 'index.ts')} imports '../cart' which resolves outside its own feature`,
      ]);
    });

    it('does not flag relative imports that stay inside the owner feature', () => {
      mkdirSync(join(fixtureRoot, 'products', 'sub'), { recursive: true });
      mkdirSync(join(fixtureRoot, 'products', 'components'), { recursive: true });
      writeFileSync(join(fixtureRoot, 'products', 'sibling-file.ts'), `export const y = 1;\n`);
      writeFileSync(join(fixtureRoot, 'products', 'sub', 'thing.ts'), `export const z = 1;\n`);
      writeFileSync(
        join(fixtureRoot, 'products', 'index.ts'),
        `import { z } from './sub/thing';\nexport { z };\nexport const lazy = () => import('./sub/thing');\n`,
      );
      writeFileSync(
        join(fixtureRoot, 'products', 'components', 'foo.ts'),
        `import { y } from '../sibling-file';\nexport { y };\n`,
      );

      expect(findFeatureBoundaryOffenders(fixtureRoot)).toEqual([]);
    });

    it('still flags cross-feature alias imports (regression)', () => {
      mkdirSync(join(fixtureRoot, 'products'), { recursive: true });
      mkdirSync(join(fixtureRoot, 'cart'), { recursive: true });
      writeFileSync(join(fixtureRoot, 'cart', 'index.ts'), `export const x = 1;\n`);
      writeFileSync(
        join(fixtureRoot, 'products', 'index.ts'),
        `import { x } from '@features/cart';\nexport { x };\n`,
      );

      expect(findFeatureBoundaryOffenders(fixtureRoot)).toEqual([
        `${join(fixtureRoot, 'products', 'index.ts')} imports @features/cart`,
      ]);
    });

    it.each([
      ['a side-effect import', `import '../cart';\n`, `'../cart' which resolves outside`],
      ['a re-export', `export { x } from '../cart';\n`, `'../cart' which resolves outside`],
      [
        'a dynamic relative import',
        `export const p = () => import('../cart/cart.page');\n`,
        `'../cart/cart.page' which resolves outside`,
      ],
      [
        'a dynamic alias import',
        `export const p = () => import('@features/cart/cart.page');\n`,
        `@features/cart`,
      ],
    ])('flags a feature reaching another by %s (#551)', (_form, source, reach) => {
      mkdirSync(join(fixtureRoot, 'products'), { recursive: true });
      mkdirSync(join(fixtureRoot, 'cart'), { recursive: true });
      writeFileSync(join(fixtureRoot, 'products', 'index.ts'), source);

      const offenders = findFeatureBoundaryOffenders(fixtureRoot);

      expect(offenders).toHaveLength(1);
      expect(offenders[0]).toContain(`${join(fixtureRoot, 'products', 'index.ts')} imports ${reach}`);
    });

    it.each([
      ['the alias', `import { CartPage } from '@features/cart/cart.page';\n`],
      ['a relative path', `import { CartPage } from '../../features/cart/cart.page';\n`],
      ['a side-effect import', `import '../../features/cart';\n`],
      ['a dynamic import', `export const p = () => import('../../features/cart/cart.page');\n`],
      ['a dynamic alias import', `export const p = () => import('@features/cart');\n`],
    ])('flags core reaching a feature by %s (#551)', (_form, source) => {
      mkdirSync(join(fixtureRoot, 'core', 'api'), { recursive: true });
      mkdirSync(join(fixtureRoot, 'features', 'cart'), { recursive: true });
      writeFileSync(join(fixtureRoot, 'core', 'api', 'client.ts'), source);

      const offenders = findCoreBoundaryOffenders(
        join(fixtureRoot, 'core'),
        join(fixtureRoot, 'features'),
      );

      expect(offenders).toHaveLength(1);
      expect(offenders[0]).toContain(join(fixtureRoot, 'core', 'api', 'client.ts'));
    });

    it.each([
      ['an alias', `import '@core/api/types';\n`],
      ['the values the application keeps', `export * from './config/environment';\n`],
      ["another package's file", `export * from './auth/auth.service';\n`],
      ['a package it does not declare', `import '@alexander-shamray/blueprint-auth';\n`],
      ['a path outside core', `export * from '../shared/money.pipe';\n`],
      ['its own test support', `export * from './api/testing/fakes';\n`],
      ['its own spec', `export * from './api/types.spec';\n`],
    ])('flags a package reaching %s', (_form, source) => {
      writeFileSync(join(fixtureRoot, 'public-api.ts'), source);

      expect(readPackage(fixtureRoot, CORE_PACKAGE).offenders).toHaveLength(1);
    });

    it('follows a package through its own files and the packages it declares', () => {
      mkdirSync(join(fixtureRoot, 'auth'), { recursive: true });
      writeFileSync(join(fixtureRoot, 'auth', 'public-api.ts'), `export * from './a';\n`);
      writeFileSync(
        join(fixtureRoot, 'auth', 'a.ts'),
        `import '@alexander-shamray/blueprint-core';\nimport '@core/api/types';\n`,
      );

      expect(readPackage(fixtureRoot, AUTH_PACKAGE).offenders).toEqual([
        `${join(fixtureRoot, 'auth', 'a.ts')} imports @core/api/types`,
      ]);
    });

    it('does not flag core importing core, by any form', () => {
      mkdirSync(join(fixtureRoot, 'core', 'api'), { recursive: true });
      mkdirSync(join(fixtureRoot, 'features', 'cart'), { recursive: true });
      writeFileSync(
        join(fixtureRoot, 'core', 'api', 'client.ts'),
        `import { a } from '../errors/a';\nimport '@core/cart';\nexport const b = () => import('./b');\n`,
      );

      expect(
        findCoreBoundaryOffenders(join(fixtureRoot, 'core'), join(fixtureRoot, 'features')),
      ).toEqual([]);
    });
  });
});
