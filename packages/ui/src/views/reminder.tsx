/** DESIGN §5.2: personal details go in the panel (straight to CD), never in the chat. */
export function DetailsReminder() {
  return (
    <p class="reminder" role="note">
      Please enter your details only in this form, not in the chat.
    </p>
  );
}
