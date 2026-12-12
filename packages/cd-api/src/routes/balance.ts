import type { Hono } from 'hono';
import type { BalanceResponse } from '@cdfg/shared';
import { requireToken, type AuthVariables, type TokenService } from '../auth.js';
import type { Store } from '../store/types.js';

/**
 * Balance API (DESIGN §9, TASKS 8.2). Called directly by the panel, never through Claude: the
 * balance is shown only inside the panel, and Claude is told just "Balance panel shown."
 */

export interface BalanceDeps {
  store: Store;
  tokens: TokenService;
}

export function registerBalanceRoutes(
  api: Hono<{ Variables: AuthVariables }>,
  { store, tokens }: BalanceDeps,
): void {
  /**
   * The signed-in account's number, name and balance. Needs a session token (from sign-in or the
   * end of sign-up): a signup token for a half-finished sign-up can't read it. 404
   * `account_gone` if the account was deleted meanwhile (e.g. a demo reset).
   */
  api.get('/balance', requireToken(tokens, ['session']), async (c) => {
    c.header('Cache-Control', 'no-store');
    const accountId = c.get('auth').accountId;
    const account = accountId ? await store.getAccount(accountId) : null;
    if (!account) return c.json({ error: 'account_gone' }, 404);
    const response: BalanceResponse = {
      accountId: account.id,
      fullName: account.fullName,
      balanceCents: await store.balanceCents(account.id),
    };
    return c.json(response);
  });
}
