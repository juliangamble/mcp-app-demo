import { useEffect, useState } from 'preact/hooks';
import type {
  ApiErrorBody,
  DepositConfirmResponse,
  IdentityResponse,
  OtpVerifyResponse,
  SignupStartResponse,
  SignupStep,
} from '@cdfg/shared/api.js';
import {
  AU_STATES,
  DEMO_PAYID,
  IDENTITY_CONSENT_TEXT,
  PASSWORD_MIN_LENGTH,
  depositSchema,
  formatCents,
  identitySchema,
  otpCodeSchema,
  signupStartSchema,
} from '@cdfg/shared/signup.js';
import { z } from 'zod';
import { TextField, atLeast, invalidProps, problemFor, useForm, wait } from '../form.js';
import { apiFetch, reportSignupCompleted, type ApiResult } from '../host.js';
import { DetailsReminder } from './reminder.js';

/**
 * Sign-up (DESIGN §4, §8; TASKS 7.9): details → verify mobile → identity → PayID deposit → done.
 * Every value goes straight from this panel to the CD Financial API, never through the chat.
 * Tokens and values are held in component state only, so closing the panel forgets them.
 *
 * No payment-card fields anywhere: the only "card" is the driver licence card number, and no
 * input uses autocomplete="cc-*", so the browser never offers to fill or save card details.
 */

type Step = 'details' | 'verify' | 'identity' | 'deposit' | 'done';

const STEPS: [Exclude<Step, 'done'>, string][] = [
  ['details', 'Your details'],
  ['verify', 'Verify mobile'],
  ['identity', 'Identity'],
  ['deposit', 'Deposit'],
];

export interface Signup {
  accountId: string;
  /** The demo "SMS" code; only when the account is at the verify step. */
  demoOtp?: string;
  token: string;
}

/** An abandoned sign-up picked up again after signing in (DESIGN §8.2). */
export interface Resume {
  step: 'verify' | 'identity' | 'deposit';
  signup: Signup;
}

const STATE_NAMES: Record<(typeof AU_STATES)[number], string> = {
  NSW: 'New South Wales',
  VIC: 'Victoria',
  QLD: 'Queensland',
  WA: 'Western Australia',
  SA: 'South Australia',
  TAS: 'Tasmania',
  ACT: 'Australian Capital Territory',
  NT: 'Northern Territory',
};

interface StepProps {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /** Handles a failed call: field errors stay with the form; anything else is shown above it. */
  fail: (
    res: ApiResult<ApiErrorBody>,
    setFieldErrors?: (e: Record<string, string>) => void,
  ) => void;
}

function StepIndicator({ step }: { step: Step }) {
  const current = step === 'done' ? STEPS.length : STEPS.findIndex(([id]) => id === step);
  return (
    <ol class="steps" aria-label="Sign-up progress">
      {STEPS.map(([id, label], i) => (
        <li
          key={id}
          class={i < current ? 'done' : i === current ? 'current' : undefined}
          aria-current={i === current ? 'step' : undefined}
        >
          <span class="step-mark" aria-hidden="true">
            {i < current ? '✓' : i + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}

function passwordStrength(password: string): [number, string] {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return [0, `${password.length} of ${PASSWORD_MIN_LENGTH} characters`];
  }
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  const score = 1 + (password.length >= 16 ? 1 : 0) + (kinds >= 3 ? 1 : 0);
  return [score, ['', 'Fair', 'Good', 'Strong'][score] ?? ''];
}

function DetailsStep({
  onDone,
  onEmailExists,
  busy,
  setBusy,
  fail,
}: StepProps & { onDone: (s: Signup) => void; onEmailExists: (email: string) => void }) {
  const form = useForm(signupStartSchema, { fullName: '', email: '', password: '', mobile: '' });
  const [score, strengthLabel] = passwordStrength(String(form.values.password));

  async function submit(e: Event) {
    e.preventDefault();
    if (busy || !form.validate()) return;
    setBusy(true);
    const res = await apiFetch<SignupStartResponse & ApiErrorBody>('/signup/start', {
      method: 'POST',
      body: form.values,
    });
    setBusy(false);
    if (res.ok && res.body) {
      onDone({
        accountId: res.body.accountId,
        demoOtp: res.body.demoOtp,
        token: res.body.signupToken,
      });
    } else if (res.status === 409 && res.body?.error === 'email_exists') {
      // Already a customer: switch to sign-in with the email filled in (DESIGN §8.2).
      onEmailExists(String(form.values.email).trim());
    } else {
      fail(res, form.setErrors);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <TextField form={form} name="fullName" label="Full name" autoComplete="name" />
      <TextField form={form} name="email" label="Email" type="email" autoComplete="email" />
      <TextField
        form={form}
        name="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        hint={`At least ${PASSWORD_MIN_LENGTH} characters. A few words together works well.`}
      />
      <div class="strength" data-score={score} aria-live="polite">
        <span class="strength-bar" aria-hidden="true">
          <span />
        </span>
        {strengthLabel}
      </div>
      <TextField
        form={form}
        name="mobile"
        label="Mobile"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        hint="Australian mobile, like 0412 345 678"
      />
      <div class="actions">
        <button type="submit" class="primary" disabled={busy}>
          {busy ? 'Creating your account…' : 'Continue'}
        </button>
      </div>
    </form>
  );
}

const codeSchema = z.object({ code: otpCodeSchema });

function VerifyStep({
  signup,
  onDone,
  busy,
  setBusy,
  fail,
}: StepProps & { signup: Signup; onDone: () => void }) {
  const form = useForm(codeSchema, { code: '' });

  // Demo: there is no real SMS, so the code is shown and filled in after a moment (DESIGN §8.1).
  useEffect(() => {
    const code = signup.demoOtp;
    if (!code) return;
    const timer = setTimeout(() => form.set('code', code), 2000);
    return () => clearTimeout(timer);
  }, [signup.demoOtp]);

  async function send(body: { code: string } | { skip: true }) {
    if (busy) return;
    setBusy(true);
    const res = await apiFetch<OtpVerifyResponse & ApiErrorBody>('/otp/verify', {
      method: 'POST',
      body,
      token: signup.token,
    });
    setBusy(false);
    if (res.ok) onDone();
    else fail(res, form.setErrors);
  }

  function submit(e: Event) {
    e.preventDefault();
    const parsed = form.validate();
    if (parsed) void send({ code: parsed.code });
  }

  return (
    <form onSubmit={submit} noValidate>
      <p>We've sent a 6-digit code to your mobile.</p>
      {signup.demoOtp && (
        <p class="demo-code" role="note">
          Demo code: <strong>{signup.demoOtp}</strong>
          <span class="muted"> (no real SMS is sent)</span>
        </p>
      )}
      <TextField
        form={form}
        name="code"
        label="Code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
      />
      <div class="actions">
        <button type="submit" class="primary" disabled={busy}>
          Verify
        </button>
        <button
          type="button"
          class="secondary"
          disabled={busy}
          onClick={() => void send({ skip: true })}
        >
          Skip for now
        </button>
      </div>
    </form>
  );
}

function IdentityStep({
  signup,
  onDone,
  busy,
  setBusy,
  fail,
}: StepProps & { signup: Signup; onDone: () => void }) {
  const form = useForm(identitySchema, {
    licenceState: '',
    licenceNumber: '',
    cardNumber: '',
    consent: false,
  });
  const [phase, setPhase] = useState<'form' | 'checking' | 'verified'>('form');

  async function submit(e: Event) {
    e.preventDefault();
    if (busy || !form.validate()) return;
    setBusy(true);
    setPhase('checking');
    // The check is simulated; the spinner keeps the step visible in the demo (DESIGN §8.1).
    const res = await atLeast(
      1500,
      apiFetch<IdentityResponse & ApiErrorBody>('/identity', {
        method: 'POST',
        body: form.values,
        token: signup.token,
      }),
    );
    if (!res.ok) {
      setBusy(false);
      setPhase('form');
      fail(res, form.setErrors);
      return;
    }
    setPhase('verified');
    await wait(900);
    setBusy(false);
    onDone();
  }

  if (phase !== 'form') {
    return (
      <div class="card status" role="status">
        {phase === 'checking' ? (
          <>
            <span class="spinner" aria-hidden="true" /> Checking your identity…
          </>
        ) : (
          <>
            <span class="tick" aria-hidden="true">
              ✓
            </span>{' '}
            Verified
          </>
        )}
      </div>
    );
  }

  const stateError = form.errors.licenceState;
  const consentError = form.errors.consent;
  return (
    <form onSubmit={submit} noValidate>
      <p>We check your driver licence to confirm who you are.</p>
      <div class="field">
        <label for="f-licenceState">Licence state or territory</label>
        <select
          id="f-licenceState"
          value={String(form.values.licenceState)}
          onChange={(e) => form.set('licenceState', e.currentTarget.value)}
          onBlur={() => form.check('licenceState')}
          {...invalidProps(stateError, stateError ? 'f-licenceState-error' : '')}
        >
          <option value="">Choose…</option>
          {AU_STATES.map((state) => (
            <option key={state} value={state}>
              {STATE_NAMES[state]}
            </option>
          ))}
        </select>
        {stateError && (
          <p class="field-error" id="f-licenceState-error">
            {stateError}
          </p>
        )}
      </div>
      <TextField form={form} name="licenceNumber" label="Licence number" autoComplete="off" />
      <TextField
        form={form}
        name="cardNumber"
        label="Licence card number"
        autoComplete="off"
        hint="Printed on your licence card; it varies by state."
      />
      <div class="field checkbox">
        <input
          id="f-consent"
          type="checkbox"
          checked={form.values.consent === true}
          onChange={(e) => form.set('consent', e.currentTarget.checked)}
          {...invalidProps(consentError, consentError ? 'f-consent-error' : '')}
        />
        <label for="f-consent">{IDENTITY_CONSENT_TEXT}</label>
        {consentError && (
          <p class="field-error" id="f-consent-error">
            {consentError}
          </p>
        )}
      </div>
      <div class="actions">
        <button type="submit" class="primary" disabled={busy}>
          Check my identity
        </button>
      </div>
    </form>
  );
}

function DepositStep({
  signup,
  onDone,
  busy,
  setBusy,
  fail,
}: StepProps & { signup: Signup; onDone: (r: DepositConfirmResponse) => void }) {
  const form = useForm(depositSchema, { amount: '' });
  const [cents, setCents] = useState<number | undefined>(undefined);
  const [phase, setPhase] = useState<'amount' | 'payid' | 'waiting' | 'received'>('amount');

  function showPayId(e: Event) {
    e.preventDefault();
    const parsed = form.validate();
    if (!parsed) return;
    setCents(parsed.amount);
    setPhase('payid');
  }

  async function sent() {
    if (busy) return;
    setBusy(true);
    setPhase('waiting');
    // Simulated payment: "waiting" for about 3 seconds, then received (DESIGN §8.3).
    const res = await atLeast(
      3000,
      apiFetch<DepositConfirmResponse & ApiErrorBody>('/deposit/payid/confirm', {
        method: 'POST',
        body: form.values,
        token: signup.token,
      }),
    );
    if (!res.ok || !res.body) {
      setBusy(false);
      setPhase('amount');
      fail(res, form.setErrors);
      return;
    }
    setPhase('received');
    await wait(1000);
    setBusy(false);
    onDone(res.body);
  }

  if (phase === 'amount' || cents === undefined) {
    return (
      <form onSubmit={showPayId} noValidate>
        <p>Make your first deposit by PayID from your usual bank.</p>
        <TextField
          form={form}
          name="amount"
          label="Amount (AUD)"
          inputMode="decimal"
          autoComplete="off"
          hint="From $1 to $1,000,000"
        />
        <div class="actions">
          <button type="submit" class="primary">
            Show PayID details
          </button>
        </div>
      </form>
    );
  }

  return (
    <div>
      <div class="card payid">
        <p class="demo-tag">Demo, do not send money</p>
        <dl>
          <div>
            <dt>PayID</dt>
            <dd>{DEMO_PAYID}</dd>
          </div>
          <div>
            <dt>Reference</dt>
            <dd>{signup.accountId}</dd>
          </div>
          <div>
            <dt>Amount</dt>
            <dd>{formatCents(cents)}</dd>
          </div>
        </dl>
      </div>
      {phase === 'payid' ? (
        <div class="actions">
          <button type="button" class="primary" onClick={() => void sent()}>
            I've sent it
          </button>
          <button type="button" class="secondary" onClick={() => setPhase('amount')}>
            Change amount
          </button>
        </div>
      ) : (
        <p class="status" role="status">
          {phase === 'waiting' ? (
            <>
              <span class="spinner" aria-hidden="true" /> Waiting for payment…
            </>
          ) : (
            <>
              <span class="tick" aria-hidden="true">
                ✓
              </span>{' '}
              Received
            </>
          )}
        </p>
      )}
    </div>
  );
}

function DoneStep({ result }: { result: DepositConfirmResponse }) {
  return (
    <div class="card done" role="status">
      <h3>
        <span class="tick" aria-hidden="true">
          ✓
        </span>{' '}
        Your CD Cash Account is open
      </h3>
      <dl>
        <div>
          <dt>Account number</dt>
          <dd>{result.accountId}</dd>
        </div>
        <div>
          <dt>Balance</dt>
          <dd>{formatCents(result.balanceCents)}</dd>
        </div>
      </dl>
      <p class="muted">
        Your PayID deposit has been received. This is a demo: no real money moved.
      </p>
      <p class="muted">
        You can carry on in the chat. Claude is told only that sign-up was completed, not your
        details.
      </p>
    </div>
  );
}

export function SignupView({
  onBack,
  onSignIn,
  resume,
}: {
  onBack: () => void;
  /** The email is already registered: sign in instead. */
  onSignIn: (email: string) => void;
  /** Start part-way, after signing in to an abandoned sign-up. */
  resume?: Resume | undefined;
}) {
  const [step, setStep] = useState<Step>(resume?.step ?? 'details');
  const [signup, setSignup] = useState<Signup | undefined>(resume?.signup);
  const [result, setResult] = useState<DepositConfirmResponse | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const go = (next: Step) => {
    setProblem(undefined);
    setStep(next);
  };

  const fail: StepProps['fail'] = (res, setFieldErrors) => {
    const body = res.body;
    if (res.status === 409 && body?.error === 'wrong_step' && body.step) {
      // The server is ahead (or behind) of the panel: resume where the account actually is.
      const resume: Record<SignupStep, Step | undefined> = {
        verify: 'verify',
        identity: 'identity',
        deposit: 'deposit',
        complete: undefined,
      };
      const next = resume[body.step];
      if (next) go(next);
      else setProblem('This account has already been opened.');
    } else if (res.status === 400 && body?.fields && setFieldErrors) {
      setProblem(undefined);
      setFieldErrors(body.fields);
    } else {
      setProblem(problemFor(res));
    }
  };

  const stepProps: StepProps = { busy, setBusy, fail };

  return (
    <section aria-labelledby="signup-heading">
      <h2 id="signup-heading">Open a CD Cash Account</h2>
      <DetailsReminder />
      <StepIndicator step={step} />
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      {step === 'details' && (
        <DetailsStep
          {...stepProps}
          onEmailExists={onSignIn}
          onDone={(s) => {
            setSignup(s);
            go('verify');
          }}
        />
      )}
      {step === 'verify' && signup && (
        <VerifyStep {...stepProps} signup={signup} onDone={() => go('identity')} />
      )}
      {step === 'identity' && signup && (
        <IdentityStep {...stepProps} signup={signup} onDone={() => go('deposit')} />
      )}
      {step === 'deposit' && signup && (
        <DepositStep
          {...stepProps}
          signup={signup}
          onDone={(r) => {
            setResult(r);
            go('done');
            // Tell Claude it worked, in one fixed sentence; nothing about the customer.
            void reportSignupCompleted();
          }}
        />
      )}
      {step === 'done' && result && <DoneStep result={result} />}
      {(step === 'details' || step === 'done') && (
        <div class="actions">
          <button type="button" class="secondary" onClick={onBack} disabled={busy}>
            Back to products
          </button>
        </div>
      )}
    </section>
  );
}
