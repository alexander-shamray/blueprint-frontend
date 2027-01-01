/**
 * The emulator as `adb` sees it: what is on the screen, what the app's process is, and what its
 * plugins logged. Node runs this as it is, as `e2e/game-day/harness.ts` says.
 */
import { _android, type AndroidDevice } from '@playwright/test';
import { message, realWaits, runProcess, waitUntil, type Observation } from '../game-day/harness.ts';
import { KEYCLOAK } from '../helpers.ts';

export const APP_ID = 'dev.ashamray.blueprint';
export const CHROME = 'com.android.chrome';
const LAUNCHER = `${APP_ID}/.MainActivity`;

/** The host's port for Chrome's DevTools socket, clear of the one `native-stream.mts` forwards. */
const DEVTOOLS_PORT = 9333;

export async function adb(...args: string[]): Promise<string> {
  const ran = await runProcess('adb', args);
  if (ran.code !== 0) throw new Error(`adb ${args.join(' ')} exited ${ran.code}: ${ran.stderr.trim()}`);
  return ran.stdout;
}

/** The device `adb` talks to: the one `ANDROID_SERIAL` names, where there are several. */
export async function attached(): Promise<AndroidDevice> {
  const serial = process.env['ANDROID_SERIAL'];
  const device = (await _android.devices()).find((each) => serial === undefined || each.serial() === serial);
  if (device === undefined) throw new Error(`adb lists no device${serial === undefined ? '' : ` ${serial}`}`);
  return device;
}

export const shell = (command: string): Promise<string> => adb('shell', command);

/** The activity in front, as `package/class`. */
export async function front(): Promise<string> {
  const dump = await shell('dumpsys activity activities');
  return /topResumedActivity=\S+ \S+ (\S+)/.exec(dump)?.[1] ?? 'nothing';
}

export async function inFront(pkg: string): Promise<Observation> {
  const activity = await front();
  return [activity.startsWith(`${pkg}/`), activity];
}

/** How many copies of the app's activity exist: a return that opened a second one would show here. */
export async function copies(): Promise<number> {
  const dump = await shell('dumpsys activity activities');
  return new Set(dump.match(new RegExp(`ActivityRecord\\{\\S+ \\S+ ${APP_ID}/\\.MainActivity`, 'g'))).size;
}

/** How many of the browser plugin's activities exist: one is under every login page that is still up. */
export async function loginTabs(): Promise<number> {
  const dump = await shell('dumpsys activity activities');
  return new Set(dump.match(new RegExp(`ActivityRecord\\{\\S+ \\S+ ${APP_ID}/\\S+\\.BrowserControllerActivity`, 'g')))
    .size;
}

/** The bars the app's window asks dark icons of. Android prints no `apr=` at all where it asks none. */
export async function darkIcons(): Promise<readonly string[]> {
  const windows = (await shell('dumpsys window windows')).split(/^ {2}Window #/m);
  const own = windows.find((each) => each.includes(`${APP_ID}/${APP_ID}.MainActivity}:`));
  if (own === undefined) throw new Error('the app has no window');
  const asked = /\bapr=(.*)/.exec(own)?.[1] ?? '';
  return ['LIGHT_STATUS_BARS', 'LIGHT_NAVIGATION_BARS'].filter((flag) => asked.split(/\s+/).includes(flag));
}

/** Where the status bar ends and the open keyboard begins, in the screen's pixels; null while it is closed. */
export async function insets(): Promise<{ statusBar: number; keyboard: number | null }> {
  const dump = await shell('dumpsys window');
  const shown = (type: string): RegExpExecArray | null =>
    new RegExp(`type=${type} frame=\\[\\d+,(\\d+)\\]\\[\\d+,(\\d+)\\](?: visibleFrame=\\S+)? visible=true`).exec(dump);
  const keyboard = shown('ime');
  return { statusBar: Number(shown('statusBars')?.[2]), keyboard: keyboard === null ? null : Number(keyboard[1]) };
}

export const pid = async (): Promise<string> => (await shell(`pidof ${APP_ID} || true`)).trim();

export async function launch(): Promise<void> {
  await shell(`am start -W -n ${LAUNCHER}`);
}

/** Stops the app's process where it stands, as Android does to one left in the background, or lets it go on. */
export const suspend = (on: boolean): Promise<string> => shell(`am ${on ? 'freeze' : 'unfreeze'} --sticky ${APP_ID}`);

export const forceStop = (pkg: string): Promise<string> => shell(`am force-stop ${pkg}`);

/** One DevTools command to Keycloak's page in Chrome, and what it answered. */
async function command(method: string, params: Record<string, unknown>): Promise<unknown> {
  const listed = await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json`, { signal: AbortSignal.timeout(5_000) });
  const pages = (await listed.json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const login = pages.find(({ type, url }) => type === 'page' && url.startsWith(KEYCLOAK));
  if (login === undefined) throw new Error(`no login page among: ${pages.map(({ url }) => url).join(', ')}`);

  const socket = new WebSocket(login.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      AbortSignal.timeout(5_000).addEventListener('abort', () => reject(new Error(`${method} was not answered`)));
      socket.onerror = () => reject(new Error('the DevTools socket failed'));
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
      socket.onmessage = ({ data }) => resolve(JSON.parse(String(data)));
    });
  } finally {
    socket.close();
  }
}

async function evaluate(expression: string): Promise<unknown> {
  const reply = await command('Runtime.evaluate', { expression, returnByValue: true });
  return (reply as { result?: { result?: { value?: unknown } } }).result?.result?.value;
}

const FORM_SHOWN = "document.visibilityState === 'visible' && document.querySelector('#password') !== null";

/** Waits for Keycloak's login page, drawn and in front in Chrome. */
export async function loginPage(): Promise<void> {
  await adb('forward', `tcp:${DEVTOOLS_PORT}`, 'localabstract:chrome_devtools_remote');
  await waitUntil(
    async () => {
      const [chrome, activity] = await inFront(CHROME);
      if (!chrome) return [false, activity];
      return evaluate(FORM_SHOWN).then(
        (shown) => [shown === true, `${activity}, the form ${String(shown)}`],
        (error: unknown) => [false, `${activity}: ${message(error)}`],
      );
    },
    90,
    'the login page in Chrome',
  );
}

/**
 * Fills the login page and submits it with the device's Enter key, because Chrome opens an app only
 * for a user's own act. Keycloak asks for the password alone where its session there is still live.
 */
export async function logIn(username: string, password: string): Promise<void> {
  for (const [id, text] of [
    ['username', username],
    ['password', password],
  ]) {
    const field = `document.querySelector('input#${id}:not([type=hidden])')`;
    if ((await evaluate(`${field}?.focus(), ${field} !== null`)) === true) await command('Input.insertText', { text });
  }
  // Pressed again while the form stands, because the keyboard sliding in can take a press.
  await waitUntil(
    async () => {
      const [chrome, activity] = await inFront(CHROME);
      if (!chrome) return [true, activity];
      // A call Chrome did not answer says nothing of the form, so it is asked again.
      const shown = await evaluate(FORM_SHOWN).catch((error: unknown) => message(error));
      if (shown === true) await shell('input keyevent KEYCODE_ENTER');
      return [shown === false, `the form: ${String(shown)}`];
    },
    60,
    'the login page taking Enter',
    realWaits,
    5_000,
  );
}

/** Has Chrome skip its first-run screens, which it does for a flag only as the app being debugged. */
export async function skipFirstRun(): Promise<void> {
  await shell("echo 'chrome --disable-fre --no-first-run' > /data/local/tmp/chrome-command-line");
  await shell(`am set-debug-app --persistent ${CHROME}`);
}

/** One call to a plugin, or one event from it, at the device's clock in milliseconds. */
export interface PluginEvent {
  readonly at: number;
  readonly what: string;
}

/** What the bridge logged since the last `clearLog`. Only a debug build logs it. */
export async function pluginEvents(): Promise<readonly PluginEvent[]> {
  const log = await shell("logcat -d -v epoch | grep -E 'methodName: [A-Za-z]+$|Notifying listeners' || true");
  return log.split('\n').flatMap((line) => {
    const at = Number(/^\s*(\d+\.\d+)/.exec(line)?.[1]) * 1000;
    const call = /pluginId: (\w+), methodName: (\w+)/.exec(line);
    const event = /Notifying listeners for event (\w+)/.exec(line);
    if (call !== null) return [{ at, what: `${call[1]}.${call[2]}` }];
    return event === null ? [] : [{ at, what: `event ${event[1]}` }];
  });
}

export const clearLog = (): Promise<string> => adb('logcat', '-c');
