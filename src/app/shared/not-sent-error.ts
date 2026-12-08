import { DisplayError } from '@core/errors/error-mapper';

/**
 * For a completed sign-in that sends nothing: "Sign in to continue." would be
 * false, and silence would not say the command never went out. Spec §6 allows it
 * (`client-architecture.md` §12, *A sign-in that sends nothing says so*).
 */
export function notSentError(): DisplayError {
  return {
    kind: 'retry',
    title: $localize`:@@error.notSentAfterSignIn:That was not sent.`,
    detail: $localize`:@@error.notSentAfterSignInDetail:You are signed in again. Press the button once more to send it.`,
  };
}
