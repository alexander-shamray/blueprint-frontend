import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Type, WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, map } from 'rxjs';
import { PackingLine, PackingOrder, PackingProposal } from '@core/api/types';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { environment } from '@core/config/environment';
import { ENVIRONMENT } from '@core/config/environment.token';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';

export const PACKING = 'http://localhost:5000/api/v1/packing';
export const ORDER_ID = '0199b0c4-8b21-7c53-8e7f-4a6b8c7f3a21';
export const NO_CONTENT = { status: 204, statusText: 'No Content' };

export const packer: CurrentUser = {
  username: 'packer',
  subject: 'a',
  permissions: ['orders:fulfil'],
  expiresAt: 0,
};

export function line(overrides: Partial<PackingLine> = {}): PackingLine {
  return {
    lineId: 'l1',
    productId: 'p1',
    productName: 'Milk',
    unit: 'C62',
    quantityStep: 1,
    orderedQuantity: 2,
    quantity: 2,
    upperBound: 2,
    replacesLineId: null,
    ...overrides,
  };
}

export const apples = line({
  lineId: 'l2',
  productId: 'p2',
  productName: 'Apples',
  unit: 'KGM',
  quantityStep: 0.1,
  orderedQuantity: 1.2,
  quantity: 1.2,
  upperBound: 1.32,
});

export function packingOrder(overrides: Partial<PackingOrder> = {}): PackingOrder {
  return {
    orderId: ORDER_ID,
    placedAt: '2026-12-14T08:00:00Z',
    currency: 'EUR',
    heldAmount: 124,
    total: 119.5,
    revision: 0,
    claimedBy: 'caller',
    claimLapsesAt: '2026-12-14T08:40:00Z',
    substitution: 'ask',
    lines: [line(), apples],
    proposal: null,
    ...overrides,
  };
}

export function proposal(overrides: Partial<PackingProposal> = {}): PackingProposal {
  return {
    proposalId: 'q1',
    state: 'open',
    total: 120.7,
    proposedAt: '2026-12-14T08:10:00Z',
    expiresAt: '2026-12-14T08:15:00Z',
    closedAt: null,
    lines: [
      {
        lineId: 'l9',
        productId: 'p9',
        productName: 'Wheat bread',
        unit: 'C62',
        quantity: 1,
        replacesLineId: 'l1',
      },
    ],
    ...overrides,
  };
}

/** A page of the area with its platform and its signed-in person under the test's hand. */
export interface Bench<T> {
  readonly fixture: ComponentFixture<T>;
  readonly controller: HttpTestingController;
  readonly user: WritableSignal<CurrentUser | null>;
  readonly id: BehaviorSubject<string>;
  readonly text: () => string;
  /** The button whose text is `label`; absent where the page offers none. */
  readonly button: (label: string) => (HTMLElement & { disabled: boolean }) | undefined;
  readonly settle: () => Promise<void>;
}

export function bench<T>(page: Type<T>, signIn = async (): Promise<void> => undefined): Bench<T> {
  const user = signal<CurrentUser | null>(packer);
  const id = new BehaviorSubject(ORDER_ID);
  TestBed.configureTestingModule({
    imports: [page],
    providers: [
      provideRouter([]),
      { provide: ENVIRONMENT, useValue: environment },
      provideHttpClient(withInterceptors([rateLimitInterceptor])),
      provideHttpClientTesting(),
      { provide: AuthService, useValue: { signIn, user: () => user, accessToken: () => 't' } },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: { paramMap: convertToParamMap({ id: ORDER_ID }) },
          paramMap: id.pipe(map((value) => convertToParamMap({ id: value }))),
        },
      },
    ],
  });

  const fixture = TestBed.createComponent(page);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;

  return {
    fixture,
    controller: TestBed.inject(HttpTestingController),
    user,
    id,
    text: () => root.textContent?.replace(/\s+/g, ' ') ?? '',
    button: (label) =>
      [...root.querySelectorAll<HTMLElement & { disabled: boolean }>('ion-button')].find(
        (el) => el.textContent?.trim() === label,
      ),
    settle: async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    },
  };
}
