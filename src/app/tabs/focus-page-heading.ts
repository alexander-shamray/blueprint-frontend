/**
 * Without it, focus stays on the tab or link that was activated, or falls to the
 * body, and a screen reader says nothing about the page that arrived. Takes an
 * `ionViewDidEnter`: an entering page is hidden until then and takes no focus.
 */
export function focusPageHeading(event: Event): void {
  const page = event.target;
  if (!(page instanceof HTMLElement)) return;

  const heading = page.querySelector<HTMLElement>(':scope > ion-header ion-title');
  if (!heading) return;

  // An `ion-title` is not focusable. This makes it so for a script, and keeps it
  // out of the tab order.
  heading.setAttribute('tabindex', '-1');
  heading.focus();
}
