import { DetailsReminder } from './reminder.js';

/** Placeholder until the sign-up steps arrive (TASKS 7.9). */
export function SignupView({ onBack }: { onBack: () => void }) {
  return (
    <section aria-labelledby="signup-heading">
      <h2 id="signup-heading">Open a CD Cash Account</h2>
      <DetailsReminder />
      <div class="card placeholder">
        <p>The sign-up form is coming in the next build.</p>
        <p class="muted">Steps: your details → verify mobile → confirm identity → PayID deposit.</p>
      </div>
      <div class="actions">
        <button type="button" class="secondary" onClick={onBack}>
          Back to products
        </button>
      </div>
    </section>
  );
}
