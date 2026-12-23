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

  it('moves by its own step, floored at one of them, and stays on the exact decimal', () => {
    expect(stepper('−').disabled).toBe(true);

    for (let tap = 0; tap < 2; tap++) {
      stepper('+').click();
      fixture.detectChanges();
    }

    expect(stepper('−').disabled).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('0.3 kg');
    expect(fixture.nativeElement.textContent).toContain('€10.00 / kg');

    expect(TestBed.inject(CartStore).lines()[0].quantity).toBe(0.3);
  });
});
