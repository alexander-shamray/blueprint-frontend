import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@core/auth/auth.service';
import { CartPersistence } from '@core/cart/cart.persistence';
import { CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { CatalogAvailability } from '@core/catalog/catalog-availability';
import { CartPage } from './cart.page';

const product = (id: string) => ({
  productId: id,
  name: `Product ${id}`,
  thumbnailUrl: null,
  amount: 10,
  currency: 'EUR',
  publishedAt: '2026-09-10T00:00:00Z',
  quantityAvailable: null,
  unit: 'C62',
  quantityStep: 1,
});

describe('CartPage', () => {
  let fixture: ComponentFixture<CartPage>;
  let controller: HttpTestingController;
  let store: CartStore;
  const signIn = vi.fn(async () => undefined);
  // Writable, so a test can start a session or hand it to somebody else.
  const session = signal<{ username: string; subject: string } | null>(null);

  beforeEach(async () => {
    signIn.mockClear();
    session.set({ username: 'demo', subject: 'a' });
    TestBed.configureTestingModule({
      imports: [CartPage],
      providers: [
        // A stub for the route `checkout()` navigates to, so that the navigation
        // does not reject with NG04002 (no route matches).
        provideRouter([{ path: 'tabs/cart/checkout', children: [] }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        CartStore,
        { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
        { provide: AuthService, useValue: { signIn, user: () => session, accessToken: () => 't' } },
      ],
    });

    store = TestBed.inject(CartStore);
    store.add(product('p1'));
    store.add(product('p2'));

    fixture = TestBed.createComponent(CartPage);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => controller.verify());

  const checkoutButton = (): (HTMLElement & { disabled: boolean }) | undefined =>
    [...fixture.nativeElement.querySelectorAll('ion-button')].find(
      (el: HTMLElement) => el.textContent?.trim() === 'Checkout',
    );

  it('opens checkout with the currency chosen, asking the platform for nothing', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    fixture.componentInstance.setCurrency('GBP');
    fixture.componentInstance.checkout();

    expect(TestBed.inject(CheckoutHandoff).currency()).toBe('GBP');
    expect(navigate).toHaveBeenCalledWith(['/tabs/cart/checkout']);
  });

  it('opens nothing for an empty cart, even if checkout() is called directly', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    store.clear();
    fixture.componentInstance.checkout();

    expect(TestBed.inject(CheckoutHandoff).currency()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('says which lines were listed in another currency, and blocks nothing', () => {
    const hints = (): HTMLElement[] => [...fixture.nativeElement.querySelectorAll('[data-testid="other-currency"]')];
    expect(hints()).toHaveLength(0);

    fixture.componentInstance.setCurrency('GBP');
    fixture.detectChanges();

    expect(hints()).toHaveLength(2);
    expect(hints()[0].textContent).toContain('Listed in EUR, so it may have no price in GBP');
    expect(checkoutButton()?.disabled).toBeFalsy();
  });

  it('says so when the device would not keep the cart', async () => {
    const note = () => fixture.nativeElement.querySelector('[data-testid="unsaved"]');
    expect(note()).toBeNull();

    vi.spyOn(TestBed.inject(CartPersistence), 'write').mockRejectedValueOnce(new Error('quota'));
    store.add(product('p1'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(note()?.textContent).toContain('could not be saved on this device');
  });

  describe('the currency across buyers', () => {
    const become = async (subject: string | null) => {
      session.set(subject === null ? null : { username: subject, subject });
      fixture.detectChanges();
      await fixture.whenStable();
    };

    it('is not the next buyer’s, and neither is the checkout it opened', async () => {
      const first = fixture.componentInstance.currency();
      fixture.componentInstance.setCurrency('GBP');
      fixture.componentInstance.checkout();

      await become(null);
      await become('b');

      expect(fixture.componentInstance.currency()).toBe(first);
      expect(TestBed.inject(CheckoutHandoff).currency()).toBeNull();
    });

    it('stays the same buyer’s over a lapsed session', async () => {
      fixture.componentInstance.setCurrency('GBP');
      fixture.componentInstance.checkout();

      await become(null);
      await become('a');

      expect(fixture.componentInstance.currency()).toBe('GBP');
      expect(TestBed.inject(CheckoutHandoff).currency()).toBe('GBP');
    });

    it('goes with whoever signs in to check out after choosing it signed out', async () => {
      await become(null);
      fixture.componentInstance.setCurrency('GBP');
      signIn.mockImplementationOnce(async () => {
        session.set({ username: 'b', subject: 'b' });
        return undefined;
      });
      fixture.componentInstance.checkout();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(TestBed.inject(CheckoutHandoff).currency()).toBe('GBP');
    });

    it('opens the next buyer’s checkout in the default, when their sign-in was for it', async () => {
      const first = fixture.componentInstance.currency();
      fixture.componentInstance.setCurrency('GBP');
      await become(null);
      signIn.mockImplementationOnce(async () => {
        session.set({ username: 'b', subject: 'b' });
        return undefined;
      });
      fixture.componentInstance.checkout();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(TestBed.inject(CheckoutHandoff).currency()).toBe(first);
    });
  });

  describe('while nobody is signed in', () => {
    beforeEach(async () => {
      session.set(null);
      fixture.detectChanges();
      await fixture.whenStable();
    });

    it('signs in first, and then opens checkout', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
      signIn.mockImplementationOnce(async () => {
        session.set({ username: 'demo', subject: 'a' });
        return undefined;
      });
      fixture.componentInstance.checkout();
      expect(navigate).not.toHaveBeenCalled();
      await fixture.whenStable();

      expect(navigate).toHaveBeenCalledWith(['/tabs/cart/checkout']);
    });

    it('asks once and stays when the sign-in ends with nobody signed in', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
      fixture.componentInstance.checkout();
      await fixture.whenStable();

      expect(signIn).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('stays when the sign-in empties the basket, which was another buyer’s', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
      signIn.mockImplementationOnce(async () => {
        store.discard();
        session.set({ username: 'other', subject: 'b' });
        return undefined;
      });
      fixture.componentInstance.checkout();
      await fixture.whenStable();

      expect(navigate).not.toHaveBeenCalled();
    });

    it('says that the sign-in failed, until somebody signs in (#597)', async () => {
      signIn.mockRejectedValueOnce('discovery failed');
      fixture.componentInstance.checkout();
      await fixture.whenStable();
      expect(fixture.componentInstance.error()).not.toBeNull();

      session.set({ username: 'other', subject: 'b' });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(fixture.componentInstance.error()).toBeNull();
    });
  });

  describe('removing, the floor and the empty cart', () => {
    const buttons = (label: string): (HTMLElement & { disabled: boolean })[] =>
      [...fixture.nativeElement.querySelectorAll('ion-button')].filter(
        (el: HTMLElement) => el.textContent?.trim() === label,
      );

    it('renders both a swipe option and a button per line, whatever the platform', async () => {
      fixture.detectChanges();

      // Which of the two shows is the stylesheet's pointer query, not a
      // platform check: spec §1 property 3 keeps that question out of screens.
      expect(buttons('Remove')).toHaveLength(2);
      expect(fixture.nativeElement.querySelectorAll('ion-item-option')).toHaveLength(2);

      (fixture.nativeElement.querySelector('ion-item-option') as HTMLElement).click();
      expect(store.lines().map((l) => l.productId)).toEqual(['p2']);
    });

    it('floors the quantity at one: − is disabled there and below one changes nothing', async () => {
      fixture.detectChanges();

      expect(buttons('−')[0].disabled).toBe(true);

      fixture.componentInstance.setQuantity('p1', 0);
      expect(store.lines()).toHaveLength(2);
      expect(store.lines()[0].quantity).toBe(1);
    });

    it('shows an empty cart with a way back to Products', async () => {
      store.clear();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(fixture.nativeElement.querySelector('app-empty-state')).not.toBeNull();
      // A click and a navigation, not the attribute: the literal routerLink
      // stays in the DOM even when RouterLink is not imported to act on it.
      const router = TestBed.inject(Router);
      const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
      buttons('Browse products')[0].click();

      expect(navigateByUrl).toHaveBeenCalledTimes(1);
      const target = navigateByUrl.mock.calls[0][0];
      const url = typeof target === 'string' ? target : router.serializeUrl(target);
      expect(url).toBe('/tabs/products');
      expect(buttons('Checkout')).toHaveLength(0);
    });
  });

  describe('availability the listing last showed', () => {
    const level = (productId: string, quantityAvailable: number | null) => ({
      ...product(productId),
      quantityAvailable,
    });
    const warnings = (): string[] =>
      [...fixture.nativeElement.querySelectorAll('[data-testid="availability-warning"]')].map(
        (el: HTMLElement) => el.textContent?.trim() ?? '',
      );

    it('warns on a line that asks for more than the listing showed, and blocks nothing', async () => {
      TestBed.inject(CatalogAvailability).record([level('p1', 1), level('p2', 0)]);
      fixture.componentInstance.setQuantity('p1', 2);
      fixture.detectChanges();

      expect(warnings()).toEqual([
        'Only 1 listed as available. The order may be refused for the rest.',
        'Listed as out of stock. The order may be refused.',
      ]);

      expect(checkoutButton()?.disabled).toBeFalsy();
    });

    it('says nothing when the level was never reported or never seen', async () => {
      TestBed.inject(CatalogAvailability).record([level('p1', null)]);
      fixture.componentInstance.setQuantity('p1', 50);
      fixture.detectChanges();

      expect(warnings()).toEqual([]);
    });
  });
});
