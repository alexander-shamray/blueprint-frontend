/**
 * The auth package: one `AuthService`, its web and native strategies, and what
 * reads it (`docs/client-architecture.md` §21).
 */
export * from './auth.interceptor';
export * from './auth.providers';
export * from './auth.service';
export * from './current-user';
export * from './native-auth.strategy';
export * from './permission.guard';
export * from './signed-in.guard';
export * from './web-auth.strategy';
