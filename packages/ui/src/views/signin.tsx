import { useState } from 'preact/hooks';
import { SIGNIN_FAILED_MESSAGE, type ApiErrorBody, type SigninResponse } from '@cdfg/shared/api.js';
import { signinSchema } from '@cdfg/shared/signup.js';
import { TextField, problemFor, useForm } from '../form.js';
import { apiFetch } from '../host.js';

/**
 * Sign-in (DESIGN §8.2, §9; TASKS 8.3): email + password, sent straight from the panel to the
 * CD Financial API, never through the chat. The reply's token is handed up and kept in memory
 * only, so closing the panel signs out.
 */
export function SigninForm({
  email = '',
  onSignedIn,
}: {
  email?: string | undefined;
  onSignedIn: (result: SigninResponse) => void;
}) {
  const form = useForm(signinSchema, { email, password: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  async function submit(e: Event) {
    e.preventDefault();
    if (busy || !form.validate()) return;
    setBusy(true);
    setProblem(undefined);
    const res = await apiFetch<SigninResponse & ApiErrorBody>('/signin', {
      method: 'POST',
      body: form.values,
    });
    setBusy(false);
    if (res.ok && res.body) {
      onSignedIn(res.body);
    } else if (res.status === 400 && res.body?.error === 'signin_failed') {
      // One message for a wrong password and an unknown email alike.
      form.set('password', '');
      setProblem(SIGNIN_FAILED_MESSAGE);
    } else if (res.status === 400 && res.body?.fields) {
      form.setErrors(res.body.fields);
    } else {
      setProblem(problemFor(res));
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      <TextField form={form} name="email" label="Email" type="email" autoComplete="email" />
      <TextField
        form={form}
        name="password"
        label="Password"
        type="password"
        autoComplete="current-password"
      />
      <div class="actions">
        <button type="submit" class="primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </div>
    </form>
  );
}
