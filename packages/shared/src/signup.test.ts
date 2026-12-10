import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  AU_STATES,
  amountSchema,
  cardNumberSchema,
  consentSchema,
  depositSchema,
  emailSchema,
  fieldErrors,
  formatCents,
  fullNameSchema,
  identitySchema,
  licenceNumberSchema,
  licenceStateSchema,
  mobileSchema,
  otpCodeSchema,
  otpVerifySchema,
  passwordSchema,
  signupStartSchema,
} from './signup.js';

function ok<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(`expected success, got: ${result.error.message}`);
  return result.data;
}

function message(schema: z.ZodType, input: unknown): string {
  const result = schema.safeParse(input);
  if (result.success) throw new Error('expected a validation error');
  return result.error.issues[0]!.message;
}

describe('fullNameSchema', () => {
  it('trims and accepts 2–100 characters', () => {
    expect(ok(fullNameSchema, '  Alex Citizen ')).toBe('Alex Citizen');
    expect(ok(fullNameSchema, 'Jo')).toBe('Jo');
    expect(ok(fullNameSchema, 'a'.repeat(100))).toHaveLength(100);
  });

  it('rejects too short, blank and too long', () => {
    expect(message(fullNameSchema, 'A')).toBe('Enter your full name');
    expect(message(fullNameSchema, '    ')).toBe('Enter your full name');
    expect(message(fullNameSchema, 'a'.repeat(101))).toBe('Use 100 characters or fewer');
  });
});

describe('emailSchema', () => {
  it('trims and lower-cases', () => {
    expect(ok(emailSchema, '  Alex.Citizen@Example.COM ')).toBe('alex.citizen@example.com');
  });

  it.each(['', 'alex', 'alex@', '@example.com', 'alex@example', 'a b@example.com'])(
    'rejects %j',
    (input) => {
      expect(message(emailSchema, input)).toBe('Enter a valid email address');
    },
  );

  it('rejects more than 254 characters', () => {
    expect(message(emailSchema, `${'a'.repeat(250)}@x.com`)).toBe('Use 254 characters or fewer');
  });
});

describe('passwordSchema', () => {
  it('accepts 12–128 characters and keeps spaces', () => {
    expect(ok(passwordSchema, ' twelve chars')).toBe(' twelve chars');
    expect(ok(passwordSchema, 'x'.repeat(128))).toHaveLength(128);
  });

  it('rejects short and overlong passwords', () => {
    expect(message(passwordSchema, 'elevenchars')).toBe('Use at least 12 characters');
    expect(message(passwordSchema, 'x'.repeat(129))).toBe('Use 128 characters or fewer');
  });
});

describe('mobileSchema', () => {
  it.each([
    ['0412 345 678', '+61412345678'],
    ['0412345678', '+61412345678'],
    ['+61 412 345 678', '+61412345678'],
    ['+61412345678', '+61412345678'],
    ['(04) 1234-5678', '+61412345678'],
  ])('normalises %j to E.164', (input, expected) => {
    expect(ok(mobileSchema, input)).toBe(expected);
  });

  it.each([
    '',
    '0212345678', // landline
    '041234567', // too short
    '04123456789', // too long
    '+64412345678', // New Zealand
    '61412345678', // missing +
    '+610412345678', // trunk 0 after country code
    '04123x5678',
  ])('rejects %j', (input) => {
    expect(message(mobileSchema, input)).toBe(
      'Enter an Australian mobile number, like 0412 345 678',
    );
  });
});

describe('otpCodeSchema', () => {
  it('accepts six digits, ignoring spaces', () => {
    expect(ok(otpCodeSchema, '123456')).toBe('123456');
    expect(ok(otpCodeSchema, '123 456')).toBe('123456');
  });

  it.each(['', '12345', '1234567', '12345a'])('rejects %j', (input) => {
    expect(message(otpCodeSchema, input)).toBe('Enter the 6-digit code');
  });
});

describe('licenceStateSchema', () => {
  it.each(AU_STATES)('accepts %s', (state) => {
    expect(ok(licenceStateSchema, state)).toBe(state);
  });

  it.each(['', 'nsw', 'NZ', 'Victoria'])('rejects %j', (input) => {
    expect(message(licenceStateSchema, input)).toBe('Choose the state or territory');
  });
});

describe('licence and card numbers', () => {
  it('upper-cases and strips separators', () => {
    expect(ok(licenceNumberSchema, 'ab 12-34')).toBe('AB1234');
    expect(ok(cardNumberSchema, 'p123 456')).toBe('P123456');
  });

  it('accepts the length limits', () => {
    expect(ok(licenceNumberSchema, '1234')).toBe('1234');
    expect(ok(licenceNumberSchema, '1234567890')).toBe('1234567890');
    expect(ok(cardNumberSchema, '123456')).toBe('123456');
    expect(ok(cardNumberSchema, 'ABCDEFGHIJ')).toBe('ABCDEFGHIJ');
  });

  it.each(['', '123', '12345678901', '12#4'])('rejects licence %j', (input) => {
    expect(message(licenceNumberSchema, input)).toBe(
      'Enter your licence number: 4 to 10 letters or numbers',
    );
  });

  it.each(['', '12345', '12345678901', '12345!'])('rejects card %j', (input) => {
    expect(message(cardNumberSchema, input)).toBe(
      'Enter your licence card number: 6 to 10 letters or numbers',
    );
  });
});

describe('consentSchema', () => {
  it('requires exactly true', () => {
    expect(ok(consentSchema, true)).toBe(true);
    for (const input of [false, 'true', 1, undefined]) {
      expect(message(consentSchema, input)).toBe('Tick the box to consent to the identity check');
    }
  });
});

describe('amountSchema', () => {
  it.each([
    ['1', 100],
    ['250', 25_000],
    ['250.5', 25_050],
    ['250.50', 25_050],
    ['$1,000.01', 100_001],
    [' 1 000 000 ', 100_000_000],
    ['1000000.00', 100_000_000],
  ])('converts %j to cents', (input, cents) => {
    expect(ok(amountSchema, input)).toBe(cents);
  });

  it('is exact where floating point would not be', () => {
    expect(ok(amountSchema, '1.29')).toBe(129);
    expect(ok(amountSchema, '1.15')).toBe(115);
    expect(ok(amountSchema, '4.35')).toBe(435);
  });

  it.each(['0.99', '0.10', '0', '1000000.01', '2000000'])('rejects out-of-range %j', (input) => {
    expect(message(amountSchema, input)).toBe('Enter an amount from $1 to $1,000,000');
  });

  it.each(['', 'abc', '1.234', '-5', '1e3', '.50', '1..0'])('rejects malformed %j', (input) => {
    expect(message(amountSchema, input)).toBe('Enter an amount in dollars, like 250 or 250.50');
  });
});

describe('step schemas', () => {
  it('parses a sign-up start body', () => {
    expect(
      ok(signupStartSchema, {
        fullName: ' Alex Citizen ',
        email: 'Alex@Example.com',
        password: 'correct horse battery',
        mobile: '0412 345 678',
      }),
    ).toEqual({
      fullName: 'Alex Citizen',
      email: 'alex@example.com',
      password: 'correct horse battery',
      mobile: '+61412345678',
    });
  });

  it('accepts a code or skip for OTP verification, nothing else', () => {
    expect(ok(otpVerifySchema, { code: '123456' })).toEqual({ code: '123456' });
    expect(ok(otpVerifySchema, { skip: true })).toEqual({ skip: true });
    expect(otpVerifySchema.safeParse({ skip: false }).success).toBe(false);
    expect(otpVerifySchema.safeParse({}).success).toBe(false);
  });

  it('parses an identity body', () => {
    expect(
      ok(identitySchema, {
        licenceState: 'VIC',
        licenceNumber: '012 345 678',
        cardNumber: 'p1234567',
        consent: true,
      }),
    ).toEqual({
      licenceState: 'VIC',
      licenceNumber: '012345678',
      cardNumber: 'P1234567',
      consent: true,
    });
  });

  it('parses a deposit body', () => {
    expect(ok(depositSchema, { amount: '500' })).toEqual({ amount: 50_000 });
  });

  it('drops unknown keys', () => {
    expect(ok(depositSchema, { amount: '5', extra: 'x' })).toEqual({ amount: 500 });
  });
});

describe('fieldErrors', () => {
  it('maps the first error of each field, without the entered values', () => {
    const result = signupStartSchema.safeParse({
      fullName: 'A',
      email: 'secret-value',
      password: 'short',
      mobile: '999',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const errors = fieldErrors(result.error);
    expect(errors).toEqual({
      fullName: 'Enter your full name',
      email: 'Enter a valid email address',
      password: 'Use at least 12 characters',
      mobile: 'Enter an Australian mobile number, like 0412 345 678',
    });
    expect(JSON.stringify(errors)).not.toContain('secret-value');
  });

  it('reports missing fields', () => {
    const result = identitySchema.safeParse({});
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(Object.keys(fieldErrors(result.error)).sort()).toEqual([
      'cardNumber',
      'consent',
      'licenceNumber',
      'licenceState',
    ]);
  });
});

describe('formatCents', () => {
  it('formats Australian dollars', () => {
    expect(formatCents(125_050)).toBe('$1,250.50');
    expect(formatCents(100)).toBe('$1.00');
  });
});
