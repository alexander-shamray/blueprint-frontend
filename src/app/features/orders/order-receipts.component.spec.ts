import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Receipt } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { OrderReceiptsComponent } from './order-receipts.component';

const URL = 'http://localhost:5000/api/v1/receipts/o1';
const FIRST = '2026-10-06T10:00:00Z';
const UNAUTHORIZED = { status: 401, statusText: 'Unauthorized' };

const receipt = (overrides: Partial<Receipt> = {}): Receipt => ({
  receiptId: 'r1',
  kind: 'sale',
  state: 'issued',
  amount: 25,
  currency: 'EUR',
  issuedAt: FIRST,
  fiscalReference: 'F-100',
  verificationUrl: 'https://fiscal.example.test/r/100',
  verificationCode: 'QR-100',
  ...overrides,
});

describe('OrderReceiptsComponent', () => {
  let fixture: ComponentFixture<OrderReceiptsComponent>;
  let controller: HttpTestingController;
  let signIn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    signIn = vi.fn(async () => undefined);
    const user = signal({ username: 'demo', subject: 'a' });
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([rateLimitInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { signIn, user: () => user, accessToken: () => 't' } },
      ],
    });
    fixture = TestBed.createComponent(OrderReceiptsComponent);
    fixture.componentRef.setInput('orderId', 'o1');
    fixture.componentRef.setInput('issuedAt', FIRST);
    fixture.detectChanges();
    controller = TestBed.inject(HttpTestingController);
  });

  afterEach(() => controller.verify());

  const button = (): HTMLElement | null => fixture.nativeElement.querySelector('ion-button');
  const rows = (): string[] =>
    [...fixture.nativeElement.querySelectorAll('[data-testid="receipt"]')].map((el: HTMLElement) =>
      (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
  const answer = async (receipts: readonly Receipt[]) => {
    controller.expectOne(URL).flush({ orderId: 'o1', receipts });
    await fixture.whenStable();
    fixture.detectChanges();
  };

  it('reads nothing until the buyer asks, then shows what verifies the receipt', async () => {
    controller.expectNone(URL);

    button()?.click();
    await answer([receipt()]);

    expect(rows()).toHaveLength(1);
    for (const text of ['Receipt', 'Reference F-100', 'code QR-100', '€25.00']) {
      expect(rows()[0]).toContain(text);
    }
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a');
    expect(link.href).toBe('https://fiscal.example.test/r/100');
    expect(link.rel).toBe('noreferrer');
    expect(button()).toBeNull();
  });

  it('never makes a link that runs of what the fiscal channel sent', async () => {
    button()?.click();
    await answer([receipt({ verificationUrl: 'javascript:alert(1)' })]);

    expect(fixture.nativeElement.querySelector('a').href).toMatch(/^unsafe:/);
  });

  it('says what a receipt not issued stands at, and shows a word it does not know as sent', async () => {
    const bare = {
      issuedAt: null,
      fiscalReference: null,
      verificationUrl: null,
      verificationCode: null,
    };
    button()?.click();
    await answer([
      receipt({ ...bare, state: 'pending' }),
      receipt({ ...bare, receiptId: 'r2', kind: 'refund', state: 'refused' }),
      receipt({ ...bare, receiptId: 'r3', kind: 'refund', state: 'abandoned' }),
      receipt({ ...bare, receiptId: 'r4', kind: 'correction', state: 'queued' }),
    ]);

    expect(rows()).toEqual([
      expect.stringContaining('Not issued yet'),
      expect.stringMatching(/^Refund receipt.*could not be issued/),
      expect.stringMatching(/^Refund receipt.*could not be issued/),
      expect.stringMatching(/^correction.*queued/),
    ]);
  });

  it('keeps what it shows and offers to read again once another is issued', async () => {
    button()?.click();
    await answer([receipt()]);

    fixture.componentRef.setInput('issuedAt', '2026-10-07T10:00:00Z');
    fixture.detectChanges();
    expect(rows()).toHaveLength(1);

    button()?.click();
    await answer([receipt(), receipt({ receiptId: 'r2', kind: 'refund' })]);
    expect(rows()).toHaveLength(2);
    expect(button()).toBeNull();
  });

  it('shows a refusal and can be asked again', async () => {
    button()?.click();
    controller
      .expectOne(URL)
      .flush({ title: 'Down', status: 503 }, { status: 503, statusText: 'Unavailable' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('app-error-banner').textContent).toContain('Down');
    button()?.click();
    await answer([]);
    expect(fixture.nativeElement.textContent).toContain('There is no receipt yet.');
    expect(fixture.componentInstance.error()).toBeNull();
  });

  it('leaves a 429 to the banner that counts its window down', async () => {
    button()?.click();
    controller
      .expectOne(URL)
      .flush({ title: 'Too many', status: 429 }, { status: 429, statusText: 'Too Many Requests' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.error()).toBeNull();
    expect((button() as HTMLElement & { disabled: boolean }).disabled).toBe(true);
  });

  it('signs in on a 401 and reads once more, but not for a page the buyer has left', async () => {
    button()?.click();
    controller.expectOne(URL).flush(null, UNAUTHORIZED);
    await fixture.whenStable();
    await answer([receipt()]);
    expect(signIn).toHaveBeenCalledOnce();
    expect(rows()).toHaveLength(1);

    fixture.componentInstance.read();
    controller.expectOne(URL).flush(null, UNAUTHORIZED);
    fixture.destroy();
    await Promise.resolve();
    controller.expectNone(URL);
  });
});
