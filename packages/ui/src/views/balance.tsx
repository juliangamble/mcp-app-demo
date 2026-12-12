import { useState } from 'preact/hooks';
import type { SigninResponse } from '@cdfg/shared/api.js';
import { DetailsReminder } from './reminder.js';
import { SigninForm } from './signin.js';
import type { Resume } from './signup.js';

interface Session {
  accountId: string;
  token: string;
}

/**
 * Check balance (DESIGN §9): sign in, then the balance (TASKS 8.4). An abandoned sign-up goes
 * back to the sign-up steps instead (DESIGN §8.2). The session token lives in memory only.
 */
export function BalanceView({
  email,
  onBack,
  onResume,
}: {
  /** Pre-filled when sign-up found the email already registered. */
  email?: string | undefined;
  onBack: () => void;
  onResume: (resume: Resume) => void;
}) {
  const [session, setSession] = useState<Session | undefined>(undefined);

  function signedIn(result: SigninResponse) {
    if (result.step === 'complete') {
      setSession({ accountId: result.accountId, token: result.sessionToken });
    } else {
      onResume({
        step: result.step,
        signup: {
          accountId: result.accountId,
          token: result.signupToken,
          ...(result.demoOtp ? { demoOtp: result.demoOtp } : {}),
        },
      });
    }
  }

  return (
    <section aria-labelledby="balance-heading">
      <h2 id="balance-heading">Your CD Cash Account</h2>
      <DetailsReminder />
      {session ? (
        <div class="card placeholder" role="status">
          <p>
            Signed in to <strong>{session.accountId}</strong>. Your balance will show here in the
            next build.
          </p>
        </div>
      ) : (
        <>
          <p>
            {email
              ? 'You already have an account with this email. Sign in to carry on.'
              : 'Sign in to see your balance.'}
          </p>
          <SigninForm email={email} onSignedIn={signedIn} />
        </>
      )}
      <div class="actions">
        <button type="button" class="secondary" onClick={onBack}>
          Back to products
        </button>
      </div>
    </section>
  );
}
