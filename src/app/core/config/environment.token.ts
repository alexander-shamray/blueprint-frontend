import { InjectionToken } from '@angular/core';
import type { Environment } from './environment.model';

/**
 * The build's configuration, provided by the composition root. It has no
 * default, so an application that provides none fails at the first injection
 * rather than calling a host nobody chose (client-architecture.md §21).
 */
export const ENVIRONMENT = new InjectionToken<Environment>('ENVIRONMENT');
