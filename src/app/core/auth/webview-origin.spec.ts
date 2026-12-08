import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CapacitorConfig } from '@capacitor/cli';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `capacitor.config.ts` decides the origin of the native token exchange, and the
 * realm grants two by name. From any other, the WebView discards the response,
 * which no mocked `fetch` can show (client-architecture.md §15).
 */

/** The `webOrigins` of the `mobile-app` client, in the backend's `realm-export.json`. */
const ANDROID_ORIGIN = 'https://localhost';
const IOS_ORIGIN = 'capacitor://localhost';

/**
 * Reads one default from the installed platform's own source, because a literal
 * would go on passing after a Capacitor major moved it. A value that cannot be
 * found throws, since a fallback would be that literal (client-architecture.md §15).
 */
function platformDefault(relativePath: string, pattern: RegExp, what: string): string {
  const file = join(process.cwd(), 'node_modules', relativePath);
  const values = [...readFileSync(file, 'utf8').matchAll(pattern)].map((match) => match[1]);

  if (values.length === 0) {
    throw new Error(
      `Could not read ${what} from ${relativePath}. Capacitor moved or renamed it, ` +
        `which means the WebView origin this app is served from may have moved too — ` +
        `check it against the mobile-app client's webOrigins before updating this pattern.`,
    );
  }

  const distinct = [...new Set(values)];
  if (distinct.length > 1) {
    throw new Error(
      `Found ${distinct.length} different values for ${what} in ${relativePath}: ` +
        `${distinct.join(', ')}. Which one applies is no longer decidable from the source.`,
    );
  }

  return distinct[0];
}

const ANDROID = 'capacitor/src/main/java/com/getcapacitor';
const IOS = 'Capacitor/Capacitor/CAPInstanceDescriptor.swift';

/**
 * `CapConfig` names a constant and `Bridge` holds its value. Reading `Bridge`
 * alone would miss a `CapConfig` that initialised from the `http` constant.
 */
function androidDefaultScheme(): string {
  const constant = platformDefault(
    `@capacitor/android/${ANDROID}/CapConfig.java`,
    /private String androidScheme = (\w+);/g,
    "CapConfig's default androidScheme",
  );

  return platformDefault(
    `@capacitor/android/${ANDROID}/Bridge.java`,
    new RegExp(`public static final String ${constant} = "([^"]+)";`, 'g'),
    `the value of Bridge.${constant}`,
  );
}

const PLATFORM_DEFAULTS = {
  android: {
    scheme: androidDefaultScheme(),
    hostname: platformDefault(
      `@capacitor/android/${ANDROID}/CapConfig.java`,
      /private String hostname = "([^"]+)";/g,
      "CapConfig's default hostname",
    ),
  },
  ios: {
    scheme: platformDefault(
      `@capacitor/ios/${IOS}`,
      /public static let scheme = "([^"]+)"/g,
      "CAPInstanceDescriptor's default scheme",
    ),
    hostname: platformDefault(
      `@capacitor/ios/${IOS}`,
      /public static let hostname = "([^"]+)"/g,
      "CAPInstanceDescriptor's default hostname",
    ),
  },
} as const;

/**
 * A variable that was absent has to be deleted: assigning it back leaves it
 * defined, and the Vitest worker may run other spec files afterwards.
 */
function restoreEnv(key: string, original: string | undefined): void {
  if (original === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = original;
}

/** The one script a stubbed `webDir` holds. */
const STUB_SCRIPT = 'main-STUB.js';

/** What it holds: the emulator build's names the host alias, a release build's does not. */
const EMULATOR_BUNDLE = "gatewayBaseUrl: 'http://10.0.2.2:5000'";
const RELEASE_BUNDLE = "gatewayBaseUrl: 'https://api.example.invalid'";

/** The directories the stubbed `readdirSync` was asked to list, since the last load. */
let bundleReads: string[] = [];

/**
 * Loads the real `capacitor.config.ts`, which reads `process.env` as it loads, so
 * both selectors are set first, whichever script runs the suite. A flagged sync
 * also reads `webDir`, stubbed here as one script, or as missing for `null`.
 */
async function loadConfig(
  env: Record<string, string>,
  bundle: string | null = EMULATOR_BUNDLE,
): Promise<CapacitorConfig> {
  process.env['BLUEPRINT_EMULATOR'] = env['BLUEPRINT_EMULATOR'] ?? '';
  process.env['npm_lifecycle_event'] = env['npm_lifecycle_event'] ?? '';
  vi.resetModules();
  bundleReads = [];
  vi.doMock('node:fs', async (original) => {
    const fs = await original<typeof import('node:fs')>();
    return {
      ...fs,
      readdirSync: (dir: string): string[] => {
        bundleReads.push(dir);
        if (bundle === null) {
          throw new Error('ENOENT: no such file or directory');
        }
        return [STUB_SCRIPT];
      },
      readFileSync: (path: string): string =>
        path.endsWith(STUB_SCRIPT) ? (bundle ?? '') : fs.readFileSync(path, 'utf8'),
    };
  });
  return (await import('../../../../capacitor.config')).default;
}

/**
 * The origin this config asks for. A platform may refuse a scheme and serve its
 * default instead, which is not modelled: that can only make the suite stricter,
 * because each platform applies the origin the realm grants it as written.
 */
function webViewOrigin(config: CapacitorConfig, platform: 'android' | 'ios'): string {
  const server = config.server ?? {};
  if (server.url !== undefined) {
    return new URL(server.url).origin;
  }

  const defaults = PLATFORM_DEFAULTS[platform];
  const declared = platform === 'android' ? server.androidScheme : server.iosScheme;

  return `${declared ?? defaults.scheme}://${server.hostname ?? defaults.hostname}`;
}

/**
 * The real config sets none of the fields that move the origin, so the cases over
 * it never take these branches: a `webViewOrigin` that stopped reading a field
 * would pass them all.
 */
describe('the origin a config asks for', () => {
  it('honours an explicit Android scheme', () => {
    const config: CapacitorConfig = { server: { androidScheme: 'http' } };

    expect(webViewOrigin(config, 'android')).toBe('http://localhost');
    expect(webViewOrigin(config, 'ios')).toBe(IOS_ORIGIN);
  });

  it('honours an explicit iOS scheme', () => {
    const config: CapacitorConfig = { server: { iosScheme: 'ionic' } };

    expect(webViewOrigin(config, 'ios')).toBe('ionic://localhost');
    expect(webViewOrigin(config, 'android')).toBe(ANDROID_ORIGIN);
  });

  it('honours a hostname, and it moves both platforms', () => {
    const config: CapacitorConfig = { server: { hostname: '10.0.2.2' } };

    expect(webViewOrigin(config, 'android')).toBe('https://10.0.2.2');
    expect(webViewOrigin(config, 'ios')).toBe('capacitor://10.0.2.2');
  });

  it('honours a live-reload server.url on both platforms', () => {
    const config: CapacitorConfig = { server: { url: 'http://10.0.2.2:5173' } };

    expect(webViewOrigin(config, 'android')).toBe('http://10.0.2.2:5173');
    expect(webViewOrigin(config, 'ios')).toBe('http://10.0.2.2:5173');
  });

  it('lets server.url override the scheme and hostname beside it', () => {
    const config: CapacitorConfig = {
      server: {
        url: 'https://reload.example:8100',
        androidScheme: 'http',
        iosScheme: 'ionic',
        hostname: '10.0.2.2',
      },
    };

    expect(webViewOrigin(config, 'android')).toBe('https://reload.example:8100');
    expect(webViewOrigin(config, 'ios')).toBe('https://reload.example:8100');
  });

  it('falls back to the platform defaults when the config overrides nothing', () => {
    expect(webViewOrigin({}, 'android')).toBe(ANDROID_ORIGIN);
    expect(webViewOrigin({}, 'ios')).toBe(IOS_ORIGIN);
  });

  /**
   * Android refuses `data` and serves `https`, and applies `ionic` with a warning
   * (`CapConfig.validateScheme`). iOS asks WebKit, which has no source here to
   * read, so neither platform's check is modelled.
   */
  it('reports what the config asked for, even where the platform would refuse it', () => {
    expect(webViewOrigin({ server: { androidScheme: 'data' } }, 'android')).toBe('data://localhost');
    expect(webViewOrigin({ server: { androidScheme: 'ionic' } }, 'android')).toBe(
      'ionic://localhost',
    );
  });
});

describe('restoring a borrowed environment variable', () => {
  const KEY = 'BLUEPRINT_WEBVIEW_ORIGIN_SPEC_SCRATCH';

  afterEach(() => {
    delete process.env[KEY];
  });

  it('deletes a key that was absent rather than blanking it', () => {
    process.env[KEY] = 'set by a test';

    restoreEnv(KEY, undefined);

    expect(KEY in process.env).toBe(false);
    expect(process.env[KEY]).toBeUndefined();
  });

  it('puts back a value that was there, including an empty one', () => {
    delete process.env[KEY];
    restoreEnv(KEY, 'original');
    expect(process.env[KEY]).toBe('original');

    restoreEnv(KEY, '');
    expect(KEY in process.env).toBe(true);
    expect(process.env[KEY]).toBe('');
  });
});

describe('the WebView origin the realm grants', () => {
  const lifecycle = process.env['npm_lifecycle_event'];
  const emulator = process.env['BLUEPRINT_EMULATOR'];

  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    restoreEnv('npm_lifecycle_event', lifecycle);
    restoreEnv('BLUEPRINT_EMULATOR', emulator);
    vi.doUnmock('node:fs');
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('a release sync serves Android from the origin mobile-app grants', async () => {
    expect(webViewOrigin(await loadConfig({}), 'android')).toBe(ANDROID_ORIGIN);
  });

  it('a release sync serves iOS from the origin mobile-app grants', async () => {
    expect(webViewOrigin(await loadConfig({}), 'ios')).toBe(IOS_ORIGIN);
  });

  /**
   * `server.androidScheme: 'http'` looks like a one-key replacement for the two
   * relaxations. It is not, and it would move Android to an origin the realm does
   * not grant (client-architecture.md §15).
   */
  it('the emulator relaxations move neither origin', async () => {
    const flagged = await loadConfig({ BLUEPRINT_EMULATOR: '1' });

    // The relaxations are on, so the origins below are the emulator config's
    // and not the release one a dead gate would hand back.
    expect(flagged.server?.cleartext).toBe(true);
    expect(flagged.android?.allowMixedContent).toBe(true);
    expect(webViewOrigin(flagged, 'android')).toBe(ANDROID_ORIGIN);
    expect(webViewOrigin(flagged, 'ios')).toBe(IOS_ORIGIN);
  });

  it('the documented emulator script moves neither origin', async () => {
    const flagged = await loadConfig({ npm_lifecycle_event: 'emulator:android' });

    expect(flagged.server?.cleartext).toBe(true);
    expect(flagged.android?.allowMixedContent).toBe(true);
    expect(webViewOrigin(flagged, 'android')).toBe(ANDROID_ORIGIN);
    expect(webViewOrigin(flagged, 'ios')).toBe(IOS_ORIGIN);
  });

  /** One `hostname` feeds both platforms, so only the scheme keeps them apart. */
  it('the two platforms are two origins, not one', async () => {
    const config = await loadConfig({});

    expect(webViewOrigin(config, 'android')).not.toBe(webViewOrigin(config, 'ios'));
  });
});

/**
 * An inherited `BLUEPRINT_EMULATOR=1` flags a sync over a release bundle, which
 * would otherwise be relaxed without a word (client-architecture.md §15).
 */
describe('an emulator sync and the bundle it copies', () => {
  const lifecycle = process.env['npm_lifecycle_event'];
  const emulator = process.env['BLUEPRINT_EMULATOR'];

  afterEach(() => {
    restoreEnv('npm_lifecycle_event', lifecycle);
    restoreEnv('BLUEPRINT_EMULATOR', emulator);
    vi.doUnmock('node:fs');
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('is refused over a release bundle', async () => {
    await expect(loadConfig({ BLUEPRINT_EMULATOR: '1' }, RELEASE_BUNDLE)).rejects.toThrow(
      /does not hold the emulator bundle/,
    );
  });

  it('is refused where there is no web build', async () => {
    await expect(loadConfig({ BLUEPRINT_EMULATOR: '1' }, null)).rejects.toThrow(
      /does not hold the emulator bundle/,
    );
  });

  it('says on stderr what it relaxes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await loadConfig({ npm_lifecycle_event: 'emulator:android' });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('server.cleartext'));
  });

  it('a release sync reads no bundle and says nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const config = await loadConfig({}, null);

    expect(config.server?.cleartext).toBeUndefined();
    expect(bundleReads).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});
