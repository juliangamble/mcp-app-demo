import { DetailsReminder } from './reminder.js';

/** Placeholder until sign-in and the balance view arrive (TASKS 8.3, 8.4). */
export function BalanceView({ onBack }: { onBack: () => void }) {
  return (
    <section aria-labelledby="balance-heading">
      <h2 id="balance-heading">Your CD Cash Account</h2>
      <DetailsReminder />
      <div class="card placeholder">
        <p>Sign-in and your balance are coming in a later build.</p>
      </div>
      <div class="actions">
        <button type="button" class="secondary" onClick={onBack}>
          Back to products
        </button>
      </div>
    </section>
  );
}
