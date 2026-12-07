import { InjectionToken } from '@angular/core';
import type { Environment } from './environment.model';

/**
 * The configuration the application was built with, provided by its
 * composition root. It has no default, so an application that provides none
 * fails where the token is first injected rather than calling a host nobody
 * chose (`docs/client-architecture.md` §21).
 */
export const ENVIRONMENT = new InjectionToken<Environment>('ENVIRONMENT');
