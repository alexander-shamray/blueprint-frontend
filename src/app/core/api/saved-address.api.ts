import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, of, throwError } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { Address } from './types';

/**
 * Web.Bff/Endpoints/SavedAddressEndpoints.cs: the signed-in buyer's one saved
 * delivery address. It is personal data, so it is never cached, persisted or
 * logged, and each screen drops its copy when nobody is signed in.
 */
@Injectable({ providedIn: 'root' })
export class SavedAddressApi {
  private readonly http = inject(HttpClient);
  private readonly url = `${inject(ENVIRONMENT).gatewayBaseUrl}/bff/v1/saved-address`;

  /**
   * The saved address, or `null` when this buyer has none. A buyer with
   * nothing saved is answered 404 and that is the ordinary first state, not a
   * failure: every other status still errors.
   */
  read(): Observable<Address | null> {
    return this.http
      .get<Address>(this.url)
      .pipe(
        catchError((failure: unknown) =>
          failure instanceof HttpErrorResponse && failure.status === 404
            ? of(null)
            : throwError(() => failure),
        ),
      );
  }

  /** Replaces the saved address, and answers with it as the server normalised it. */
  save(address: Address): Observable<Address> {
    return this.http.put<Address>(this.url, address);
  }

  /** Forgets it. The server answers 204 whether or not one was saved. */
  remove(): Observable<void> {
    return this.http.delete<void>(this.url);
  }
}
