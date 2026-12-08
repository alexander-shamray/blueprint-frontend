import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { App } from './app';

describe('App', () => {
  it('is the ion-app shell and nothing else — one outlet, no chrome of its own', async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const shell: HTMLElement | null = fixture.nativeElement.querySelector('ion-app');
    expect(shell).not.toBeNull();

    // Every screen is reached through a route, so an `App` without the outlet is
    // created with no error and shows nothing.
    expect(shell!.querySelector('router-outlet')).not.toBeNull();

    expect(fixture.nativeElement.children).toHaveLength(1);
  });
});
