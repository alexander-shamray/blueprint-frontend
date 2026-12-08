import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideAuth } from './auth.providers';
import { AuthService } from './auth.service';
import { NativeAuthStrategy } from './native-auth.strategy';
import { WebAuthStrategy } from './web-auth.strategy';

/**
 * The web build never takes the native branch, so without these cases a wrong
 * pick would show only on a device. With stand-ins for both strategies, no case
 * configures the OAuth library or opens the Keychain.
 */
describe('provideAuth', () => {
  // TestBed runs app initialisers when it finalises the module, so the one in
  // `provideAuth()` calls `initialize` on whichever stand-in the factory picked.
  const web = { name: 'web', initialize: vi.fn(async () => undefined) };
  const native = { name: 'native', initialize: vi.fn(async () => undefined) };

  function resolve(): unknown {
    TestBed.configureTestingModule({
      providers: [
        provideAuth(),
        // After provideAuth(), so that these win over the real strategies.
        { provide: WebAuthStrategy, useValue: web },
        { provide: NativeAuthStrategy, useValue: native },
      ],
    });

    return TestBed.inject(AuthService);
  }

  beforeEach(() => {
    web.initialize.mockClear();
    native.initialize.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('picks the native strategy on a device, and initialises that one', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);

    expect(resolve()).toBe(native);
    expect(native.initialize).toHaveBeenCalledOnce();
    expect(web.initialize).not.toHaveBeenCalled();
  });

  it('picks the web strategy in a browser, and initialises that one', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);

    expect(resolve()).toBe(web);
    expect(web.initialize).toHaveBeenCalledOnce();
    expect(native.initialize).not.toHaveBeenCalled();
  });
});
