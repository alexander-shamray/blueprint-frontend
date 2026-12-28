import { Observable, from, switchMap } from 'rxjs';

/**
 * Sends at once, or once `wait` settles where there is something to wait for. Here and not
 * beside the auth interceptor, whose package declares no `rxjs` peer (client-architecture.md §21).
 */
export function sendAfter<T>(wait: Promise<void> | null, send: () => Observable<T>): Observable<T> {
  return wait === null ? send() : from(wait).pipe(switchMap(send));
}
