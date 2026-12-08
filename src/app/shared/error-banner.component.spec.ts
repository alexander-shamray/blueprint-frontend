import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ErrorBannerComponent } from './error-banner.component';

const rateLimited = {
  kind: 'rateLimited' as const,
  title: 'Too many requests',
  detail: null,
  retryAfterSeconds: 60,
};

describe('ErrorBannerComponent', () => {
  it('heading() does not throw when error is null', () => {
    const fixture = TestBed.createComponent(ErrorBannerComponent);
    fixture.componentRef.setInput('error', null);

    // Called directly, because the template reads it only inside
    // `@if (error(); as e)`, so rendering a null error would not reach it.
    expect(() => (fixture.componentInstance as unknown as { heading: () => string }).heading()).not.toThrow();
    expect((fixture.componentInstance as unknown as { heading: () => string }).heading()).toBe(
      'Something went wrong.',
    );
  });

  it('says an earlier submission went through when a reused id is refused without a title', () => {
    const fixture = TestBed.createComponent(ErrorBannerComponent);
    fixture.componentRef.setInput('error', { kind: 'idReused', title: '', detail: null });
    fixture.detectChanges();

    // This 409 proves that the id's first command was applied and that this one
    // was not (`client-architecture.md` §5), and the fallback "Something went
    // wrong." would say neither.
    expect(fixture.nativeElement.textContent).toContain(
      'An earlier submission from this form already went through, so this changed one was not applied.',
    );
  });

  it('renders the seconds the page is counting, not the number the response carried', () => {
    const fixture = TestBed.createComponent(ErrorBannerComponent);
    fixture.componentRef.setInput('error', rateLimited);
    fixture.componentRef.setInput('retryInSeconds', 17);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Retry in 17s.');
    expect(fixture.nativeElement.textContent).not.toContain('Retry in 60s.');
  });

  it('says the window has closed rather than counting down to zero', () => {
    const fixture = TestBed.createComponent(ErrorBannerComponent);
    fixture.componentRef.setInput('error', rateLimited);
    fixture.componentRef.setInput('retryInSeconds', 0);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('You can try again now.');
    expect(fixture.nativeElement.textContent).not.toContain('Retry in 0s.');
  });

  it('falls back to the mapped value when no page is counting', () => {
    const fixture = TestBed.createComponent(ErrorBannerComponent);
    fixture.componentRef.setInput('error', rateLimited);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Retry in 60s.');
  });
});
