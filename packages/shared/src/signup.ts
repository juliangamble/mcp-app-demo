import { z } from 'zod';

/**
 * Sign-up field schemas (DESIGN §8.1), shared by the panel (inline validation) and the API
 * (the real check). Messages are written for the customer and never repeat the value they
 * entered, so a failed parse is safe to log.
 */

export const AU_STATES = ['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT'] as const;
export type AuState = (typeof AU_STATES)[number];

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const DEPOSIT_MIN_CENTS = 100; // $1
export const DEPOSIT_MAX_CENTS = 100_000_000; // $1,000,000
export const OTP_LENGTH = 6;

/** Demo PayID shown for the deposit (DESIGN §8.3). Non-resolvable: `.example` is reserved. */
export const DEMO_PAYID = 'deposits@cdfinancial.example';

/** Version of the identity-check consent wording, stored with each consent (DESIGN §12). */
export const IDENTITY_CONSENT_VERSION = '2026-12-10';
export const IDENTITY_CONSENT_TEXT = 'I consent to CD Financial Group checking my identity.';

/** Removes spaces, hyphens, dots and brackets that people type in numbers. */
const stripSeparators = (value: string) => value.replace(/[\s\-.()]/g, '');

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, 'Enter your full name')
  .max(100, 'Use 100 characters or fewer');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Use 254 characters or fewer')
  .pipe(z.email('Enter a valid email address'));

/** Not trimmed: spaces are allowed in passwords and count towards the length. */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Use ${PASSWORD_MAX_LENGTH} characters or fewer`);

/** Australian mobile, `04xx xxx xxx` or `+61 4xx xxx xxx`, stored as E.164 (`+614xxxxxxxx`). */
export const mobileSchema = z
  .string()
  .transform(stripSeparators)
  .refine((value) => /^(?:04\d{8}|\+614\d{8})$/.test(value), {
    message: 'Enter an Australian mobile number, like 0412 345 678',
  })
  .transform((value) => (value.startsWith('+') ? value : `+61${value.slice(1)}`));

export const otpCodeSchema = z
  .string()
  .transform(stripSeparators)
  .refine((value) => new RegExp(`^\\d{${OTP_LENGTH}}$`).test(value), {
    message: `Enter the ${OTP_LENGTH}-digit code`,
  });

export const licenceStateSchema = z.enum(AU_STATES, 'Choose the state or territory');

const alphanumeric = (min: number, max: number, label: string) =>
  z
    .string()
    .transform((value) => stripSeparators(value).toUpperCase())
    .refine((value) => new RegExp(`^[A-Z0-9]{${min},${max}}$`).test(value), {
      message: `Enter your ${label}: ${min} to ${max} letters or numbers`,
    });

/** Lenient on purpose: formats vary by state (DESIGN §8.1). */
export const licenceNumberSchema = alphanumeric(4, 10, 'licence number');
export const cardNumberSchema = alphanumeric(6, 10, 'licence card number');

export const consentSchema = z.literal(true, 'Tick the box to consent to the identity check');

/**
 * Deposit amount in dollars, as typed (`1000`, `1,000.50`, `$250`), converted to integer cents
 * without floating-point arithmetic.
 */
export const amountSchema = z
  .string()
  .transform((value) => value.replace(/[\s,$]/g, ''))
  .refine((value) => /^\d{1,9}(?:\.\d{1,2})?$/.test(value), {
    message: 'Enter an amount in dollars, like 250 or 250.50',
  })
  .transform((value) => {
    const [dollars = '0', cents = ''] = value.split('.');
    return Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
  })
  .refine((cents) => cents >= DEPOSIT_MIN_CENTS && cents <= DEPOSIT_MAX_CENTS, {
    message: 'Enter an amount from $1 to $1,000,000',
  });

// Request bodies, one per sign-up step (TASKS 7.5–7.8).

export const signupStartSchema = z.object({
  fullName: fullNameSchema,
  email: emailSchema,
  password: passwordSchema,
  mobile: mobileSchema,
});

export const otpVerifySchema = z.union([
  z.object({ code: otpCodeSchema }),
  z.object({ skip: z.literal(true) }),
]);

export const identitySchema = z.object({
  licenceState: licenceStateSchema,
  licenceNumber: licenceNumberSchema,
  cardNumber: cardNumberSchema,
  consent: consentSchema,
});

export const depositSchema = z.object({
  amount: amountSchema,
});

/**
 * Sign-in (TASKS 8.1). The password isn't held to the sign-up rules: a wrong one simply fails,
 * with the same generic message as an unknown email.
 */
export const signinSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(1, 'Enter your password')
    .max(PASSWORD_MAX_LENGTH, `Use ${PASSWORD_MAX_LENGTH} characters or fewer`),
});

export type SignupStartInput = z.input<typeof signupStartSchema>;
export type SignupStart = z.output<typeof signupStartSchema>;
export type OtpVerify = z.output<typeof otpVerifySchema>;
export type IdentityInput = z.input<typeof identitySchema>;
export type Identity = z.output<typeof identitySchema>;
export type DepositInput = z.input<typeof depositSchema>;
export type Deposit = z.output<typeof depositSchema>;
export type SigninInput = z.input<typeof signinSchema>;
export type Signin = z.output<typeof signinSchema>;

/** First error message per field, for inline display next to each input. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join('.') || '_';
    out[key] ??= issue.message;
  }
  return out;
}

/** Formats integer cents as Australian dollars, e.g. 125050 → "$1,250.50". */
export function formatCents(cents: number): string {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);
}
