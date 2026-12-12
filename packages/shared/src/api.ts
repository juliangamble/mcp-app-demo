/**
 * Shapes of the CD Financial API's JSON replies (DESIGN §8), shared by the server (cd-api) and
 * the panel (ui), so both sides agree on them.
 */

/** Where an account is in sign-up. Accounts are created after the details step. */
export const SIGNUP_STEPS = ['verify', 'identity', 'deposit', 'complete'] as const;
export type SignupStep = (typeof SIGNUP_STEPS)[number];

/**
 * Every error reply: a stable code, plus per-field messages (`invalid`, `wrong_code`,
 * `code_expired`) or the account's current step (`wrong_step`).
 */
export interface ApiErrorBody {
  error: string;
  fields?: Record<string, string>;
  step?: SignupStep;
}

export interface SignupStartResponse {
  accountId: string;
  step: SignupStep;
  /** Demo only: the "SMS" code, shown on screen instead of being texted (DESIGN §8.1). */
  demoOtp: string;
  /** Bearer token for the rest of sign-up, bound to this account. */
  signupToken: string;
  signupTokenExpiresAt: number;
}

export interface StepResponse {
  step: SignupStep;
}

export interface OtpVerifyResponse extends StepResponse {
  /** False when the customer skipped the code (allowed in the demo). */
  phoneVerified: boolean;
}

export interface IdentityResponse extends StepResponse {
  identityStatus: 'unchecked' | 'verified';
  /** Last three characters of the licence number, for "Licence ending 678". */
  licenceLast3: string;
}

export interface DepositConfirmResponse extends StepResponse {
  accountId: string;
  /** The deposit just recorded, in cents. */
  depositCents: number;
  balanceCents: number;
  /** Bearer token for the signed-in account; replaces the signup token, which stops working. */
  sessionToken: string;
  sessionTokenExpiresAt: number;
}

/** Shown for every failed sign-in, so it never reveals whether an email is registered. */
export const SIGNIN_FAILED_MESSAGE =
  "That email and password don't match. Check them and try again.";

/**
 * Sign-in reply (TASKS 8.1). A finished account gets a session token for the balance. An
 * abandoned sign-up gets a signup token instead, to resume at its step (DESIGN §8.2), plus a
 * fresh demo code when that step is verify.
 */
export type SigninResponse =
  | {
      step: 'complete';
      accountId: string;
      sessionToken: string;
      sessionTokenExpiresAt: number;
    }
  | {
      step: Exclude<SignupStep, 'complete'>;
      accountId: string;
      signupToken: string;
      signupTokenExpiresAt: number;
      demoOtp?: string;
    };

/** Balance reply (TASKS 8.2), for the signed-in account only. */
export interface BalanceResponse {
  accountId: string;
  fullName: string;
  /** Sum of received deposits; AUD cents. */
  balanceCents: number;
}
