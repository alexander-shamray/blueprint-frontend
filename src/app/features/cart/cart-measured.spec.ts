import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from '@core/auth/auth.service';
import { CartPersistence } from '@core/cart/cart.persistence';
import { CartStore } from '@core/cart/cart.store';
import { CartPage } from './cart.page';

describe('CartPage, for a product sold by measure', () => {
  let fixture: ComponentFixture<CartPage>;
  let controller: HttpTestingController;

  beforeEach(async () => {
    const user = signal({ username: 'demo', subject: 'a' });
    TestBed.configureTestingModule({
      imports: [CartPage],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        CartStore,
        {
          provide: CartPersistence,
          useValue: { read: async () => [], write: async () => undefined },
        },
        { provide: AuthService, useValue: { user: () => user, accessToken: () => 't' } },
      ],
    });
    TestBed.inject(CartStore).add({
      productId: 'p3',
      name: 'Apples',
      thumbnailUrl: null,
      amount: 10,
      currency: 'EUR',
      publishedAt: '2026-09-10T00:00:00Z',
      quantityAvailable: null,
      unit: 'KGM',
      quantityStep: 0.1,
    });

    fixture = TestBed.createComponent(CartPage);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => controller.verify());

  const stepper = (label: string): HTMLElement & { disabled: boolean } => {
    const rows = [...fixture.nativeElement.querySelectorAll('ion-item-sliding')];
    return [...rows[0].querySelectorAll('ion-button')].find(
      (b: HTMLElement) => b.textContent?.trim() === label,
    );
  };

  it('moves by its own step, floored at one of them, and is quoted at the exact decimal', () => {
    expect(stepper('−').disabled).toBe(true);

    for (let tap = 0; tap < 2; tap++) {
      stepper('+').click();
      fixture.detectChanges();
    }

    expect(stepper('−').disabled).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('0.3 kg');
    expect(fixture.nativeElement.textContent).toContain('€10.00 / kg');

    fixture.componentInstance.getQuote();
    const request = controller.expectOne((r) => r.url.includes('/quote'));
    expect(request.request.body.lines).toEqual([{ productId: 'p3', quantity: 0.3 }]);
    request.flush({
      currency: 'EUR',
      lines: [],
      total: 0,
      authorisationAmount: 0,
      unpriced: [],
    });
  });

  const quoteOf = async (total: number, authorisationAmount: number) => {
    fixture.componentInstance.getQuote();
    controller
      .expectOne((r) => r.url.includes('/quote'))
      .flush({
        currency: 'EUR',
        lines: [
          {
            productId: 'p3',
            name: 'Apples',
            amount: 10,
            quantity: 0.1,
            lineTotal: 1,
            unit: 'KGM',
            quantityStep: 0.1,
          },
        ],
        total,
        authorisationAmount,
        unpriced: [],
      });
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('[data-testid="up-to"]') as HTMLElement | null;
  };

  it('says the most it may come to, as the BFF sent it, beside the total', async () => {
    expect((await quoteOf(1, 1.1))?.textContent).toContain('Up to €1.10');
    expect(fixture.nativeElement.textContent).toContain('0.1 kg × €10.00');
  });

  it('says no more than the total where the two are one', async () => {
    expect(await quoteOf(1, 1)).toBeNull();
  });
});
