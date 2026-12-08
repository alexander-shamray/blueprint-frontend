import { signal } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { CommandIdentity } from '@core/commands/command-id';
import { FormSends } from './form-sends';

function buyer(subject: string): CurrentUser {
  return { username: subject, subject, permissions: [], expiresAt: 0 };
}

describe('FormSends', () => {
  const user = signal<CurrentUser | null>(null);
  let identity: CommandIdentity;
  let sends: FormSends;

  beforeEach(() => {
    user.set(buyer('a'));
    identity = new CommandIdentity();
    sends = new FormSends({ user: () => user } as unknown as AuthService, identity);
  });

  it('reads a reply whose sender, entry and id all still stand, and awaits it until then', () => {
    const dropped = vi.spyOn(identity, 'onDropped');
    expect(sends.awaited()).toBe(false);

    const landed = sends.sent(identity.begin());
    expect(sends.awaited()).toBe(true);

    expect(landed()).toBe(true);
    expect(sends.awaited()).toBe(false);
    expect(dropped).not.toHaveBeenCalled();
  });

  it.each([
    ['the sender signed out', () => user.set(null)],
    ['somebody else signed in', () => user.set(buyer('b'))],
    ['the form was started again', () => sends.startAgain()],
    ['the id was replaced', () => identity.onSuccess()],
  ])('drops a reply, and does not await it, once %s', (_case, moveOn) => {
    const dropped = vi.spyOn(identity, 'onDropped');
    const commandId = identity.begin();
    const landed = sends.sent(commandId);

    moveOn();

    expect(sends.awaited()).toBe(false);
    expect(landed()).toBe(false);
    expect(dropped).toHaveBeenCalledExactlyOnceWith(commandId);
  });

  it('awaits a second send after the first has landed', () => {
    const first = sends.sent(identity.begin());
    const second = sends.sent(identity.begin());

    first();
    expect(sends.awaited()).toBe(true);
    second();
    expect(sends.awaited()).toBe(false);
  });

  it('tells an entry that still stands from one started again since', () => {
    const before = sends.entry();
    expect(before()).toBe(true);

    sends.startAgain();

    expect(before()).toBe(false);
    expect(sends.entry()()).toBe(true);
  });
});
