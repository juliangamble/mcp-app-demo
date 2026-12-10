import type { AuState } from '@cdfg/shared';

/**
 * Storage for the demo (DESIGN §12). The interface is async and runtime-agnostic so it can be
 * backed by SQLite on Node (packages/node), Cloudflare D1 on Workers (later) or memory in tests.
 *
 * Times are milliseconds since the epoch. Emails are compared case-insensitively. Encrypted
 * fields are opaque strings produced by the crypto service; the store never sees plaintext
 * licence or card numbers.
 */

/** Where an account is in sign-up. Accounts are created after the details step. */
export const SIGNUP_STEPS = ['verify', 'identity', 'deposit', 'complete'] as const;
export type SignupStep = (typeof SIGNUP_STEPS)[number];

export type IdentityStatus = 'unchecked' | 'verified';

export interface AccountRecord {
  /** Account number, e.g. "CD-48213". Also the PayID deposit reference. */
  id: string;
  fullName: string;
  email: string;
  /** Australian mobile in E.164, e.g. "+61412345678". */
  mobileE164: string;
  phoneVerified: boolean;
  passwordHash: string;
  passwordSalt: string;
  licenceState: AuState | null;
  licenceNumberEnc: string | null;
  /** Last three characters of the licence number, for display only. */
  licenceLast3: string | null;
  licenceCardEnc: string | null;
  identityStatus: IdentityStatus;
  signupStep: SignupStep;
  createdAt: number;
}

export type NewAccount = Pick<
  AccountRecord,
  'id' | 'fullName' | 'email' | 'mobileE164' | 'passwordHash' | 'passwordSalt' | 'createdAt'
>;

/** The fields that change after an account is created. */
export type AccountPatch = Partial<
  Pick<
    AccountRecord,
    | 'phoneVerified'
    | 'licenceState'
    | 'licenceNumberEnc'
    | 'licenceLast3'
    | 'licenceCardEnc'
    | 'identityStatus'
    | 'signupStep'
  >
>;

export type CreateAccountResult =
  { ok: true; account: AccountRecord } | { ok: false; reason: 'email_exists' | 'id_exists' };

export type DepositStatus = 'pending' | 'received';

export interface DepositRecord {
  id: string;
  accountId: string;
  amountCents: number;
  method: 'payid';
  /** The account number the customer quotes with the payment. */
  reference: string;
  status: DepositStatus;
  createdAt: number;
}

export interface ConsentRecord {
  accountId: string;
  kind: 'identity_check';
  /** Version of the consent wording the customer accepted. */
  version: string;
  acceptedAt: number;
}

/**
 * `tool`: minted per tool call, identifies no one. `signup`: bound to an account during sign-up
 * (verify, identity, deposit) and can't read the balance. `session`: a signed-in account.
 */
export type ApiTokenKind = 'tool' | 'signup' | 'session';

export interface ApiTokenRecord {
  /** The lookup key. Callers may store a hash of the token rather than the token itself. */
  token: string;
  kind: ApiTokenKind;
  /** Null for tool tokens, which are minted before anyone signs up or signs in. */
  accountId: string | null;
  expiresAt: number;
}

export interface OtpRecord {
  accountId: string;
  code: string;
  expiresAt: number;
}

export interface Store {
  /** Creates an account with phone unverified, identity unchecked and step `verify`. */
  createAccount(account: NewAccount): Promise<CreateAccountResult>;
  getAccount(id: string): Promise<AccountRecord | null>;
  findAccountByEmail(email: string): Promise<AccountRecord | null>;
  /** Applies the patch; false if there is no such account. */
  updateAccount(id: string, patch: AccountPatch): Promise<boolean>;
  /** Newest first, for the admin page. */
  listAccounts(): Promise<AccountRecord[]>;

  /** Rejects if the account doesn't exist or the deposit ID is taken. */
  addDeposit(deposit: DepositRecord): Promise<void>;
  /** Oldest first. */
  listDeposits(accountId: string): Promise<DepositRecord[]>;
  /** Sum of received deposits, in cents. */
  balanceCents(accountId: string): Promise<number>;

  /** Rejects if the account doesn't exist. */
  addConsent(consent: ConsentRecord): Promise<void>;
  listConsents(accountId: string): Promise<ConsentRecord[]>;

  putToken(token: ApiTokenRecord): Promise<void>;
  /** Null if missing or expired (`expiresAt <= now`). */
  getToken(token: string, now: number): Promise<ApiTokenRecord | null>;
  deleteToken(token: string): Promise<void>;

  /** Replaces any earlier code for the account. Rejects if the account doesn't exist. */
  putOtp(otp: OtpRecord): Promise<void>;
  /** Null if missing or expired (`expiresAt <= now`). */
  getOtp(accountId: string, now: number): Promise<OtpRecord | null>;
  deleteOtp(accountId: string): Promise<void>;

  /** Deletes expired tokens and codes; returns how many rows went. */
  purgeExpired(now: number): Promise<number>;
  /** Deletes everything (admin "reset demo"). */
  resetAll(): Promise<void>;
}
