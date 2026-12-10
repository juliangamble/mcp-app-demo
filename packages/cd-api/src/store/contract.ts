import { beforeEach, describe, expect, it } from 'vitest';
import type { DepositRecord, NewAccount, Store } from './types.js';

/**
 * Behaviour every Store must have. Run it against each implementation:
 * `describeStoreContract('MemoryStore', () => new MemoryStore())`.
 * Exported as `@cdfg/cd-api/testing` so packages/node can test SqliteStore with it.
 */
export function describeStoreContract(name: string, makeStore: () => Store | Promise<Store>) {
  describe(`${name} (Store contract)`, () => {
    let store: Store;

    beforeEach(async () => {
      store = await makeStore();
    });

    const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);

    const alex: NewAccount = {
      id: 'CD-10001',
      fullName: 'Alex Citizen',
      email: 'alex@example.com',
      mobileE164: '+61412345678',
      passwordHash: 'hash-a',
      passwordSalt: 'salt-a',
      createdAt: T0,
    };
    const sam: NewAccount = {
      ...alex,
      id: 'CD-10002',
      fullName: 'Sam Sample',
      email: 'sam@example.com',
      createdAt: T0 + 1000,
    };

    const deposit = (overrides: Partial<DepositRecord> = {}): DepositRecord => ({
      id: 'dep-1',
      accountId: alex.id,
      amountCents: 50_000,
      method: 'payid',
      reference: alex.id,
      status: 'received',
      createdAt: T0 + 5000,
      ...overrides,
    });

    describe('accounts', () => {
      it('creates an account with sign-up defaults', async () => {
        const result = await store.createAccount(alex);
        const expected = {
          ...alex,
          phoneVerified: false,
          licenceState: null,
          licenceNumberEnc: null,
          licenceLast3: null,
          licenceCardEnc: null,
          identityStatus: 'unchecked',
          signupStep: 'verify',
        };
        expect(result).toEqual({ ok: true, account: expected });
        expect(await store.getAccount(alex.id)).toEqual(expected);
      });

      it('returns null for an unknown account', async () => {
        expect(await store.getAccount('CD-00000')).toBeNull();
        expect(await store.findAccountByEmail('nobody@example.com')).toBeNull();
      });

      it('finds an account by email, ignoring case', async () => {
        await store.createAccount(alex);
        expect((await store.findAccountByEmail('ALEX@Example.com'))?.id).toBe(alex.id);
      });

      it('rejects a duplicate email, ignoring case', async () => {
        await store.createAccount(alex);
        const result = await store.createAccount({ ...sam, email: 'Alex@Example.COM' });
        expect(result).toEqual({ ok: false, reason: 'email_exists' });
        expect(await store.getAccount(sam.id)).toBeNull();
      });

      it('rejects a duplicate account number', async () => {
        await store.createAccount(alex);
        expect(await store.createAccount({ ...sam, id: alex.id })).toEqual({
          ok: false,
          reason: 'id_exists',
        });
      });

      it('updates only the patched fields', async () => {
        await store.createAccount(alex);
        expect(
          await store.updateAccount(alex.id, {
            phoneVerified: true,
            licenceState: 'VIC',
            licenceNumberEnc: 'enc-licence',
            licenceLast3: '678',
            licenceCardEnc: 'enc-card',
            identityStatus: 'verified',
            signupStep: 'deposit',
          }),
        ).toBe(true);
        expect(await store.getAccount(alex.id)).toEqual({
          ...alex,
          phoneVerified: true,
          licenceState: 'VIC',
          licenceNumberEnc: 'enc-licence',
          licenceLast3: '678',
          licenceCardEnc: 'enc-card',
          identityStatus: 'verified',
          signupStep: 'deposit',
        });

        await store.updateAccount(alex.id, { signupStep: 'complete' });
        const after = await store.getAccount(alex.id);
        expect(after?.signupStep).toBe('complete');
        expect(after?.licenceState).toBe('VIC');
      });

      it('reports an update to an unknown account', async () => {
        expect(await store.updateAccount('CD-00000', { phoneVerified: true })).toBe(false);
      });

      it('returns copies, not live records', async () => {
        await store.createAccount(alex);
        const copy = await store.getAccount(alex.id);
        if (!copy) throw new Error('account missing');
        copy.fullName = 'Changed';
        expect((await store.getAccount(alex.id))?.fullName).toBe(alex.fullName);
      });

      it('lists accounts newest first', async () => {
        await store.createAccount(alex);
        await store.createAccount(sam);
        expect((await store.listAccounts()).map((a) => a.id)).toEqual([sam.id, alex.id]);
      });
    });

    describe('deposits', () => {
      beforeEach(async () => {
        await store.createAccount(alex);
        await store.createAccount(sam);
      });

      it('lists deposits oldest first and sums only received ones', async () => {
        await store.addDeposit(deposit({ id: 'dep-2', amountCents: 2_500, createdAt: T0 + 9000 }));
        await store.addDeposit(deposit());
        await store.addDeposit(deposit({ id: 'dep-3', amountCents: 999, status: 'pending' }));
        await store.addDeposit(deposit({ id: 'dep-4', accountId: sam.id, amountCents: 7 }));

        expect((await store.listDeposits(alex.id)).map((d) => d.id)).toEqual([
          'dep-1',
          'dep-3',
          'dep-2',
        ]);
        expect(await store.listDeposits(alex.id)).toContainEqual(deposit());
        expect(await store.balanceCents(alex.id)).toBe(52_500);
        expect(await store.balanceCents(sam.id)).toBe(7);
      });

      it('has a zero balance with no deposits', async () => {
        expect(await store.balanceCents(alex.id)).toBe(0);
        expect(await store.listDeposits(alex.id)).toEqual([]);
      });

      it('rejects a deposit for an unknown account', async () => {
        await expect(store.addDeposit(deposit({ accountId: 'CD-00000' }))).rejects.toThrow();
      });

      it('rejects a duplicate deposit ID', async () => {
        await store.addDeposit(deposit());
        await expect(store.addDeposit(deposit())).rejects.toThrow();
      });
    });

    describe('consents', () => {
      it('records consents per account', async () => {
        await store.createAccount(alex);
        const consent = {
          accountId: alex.id,
          kind: 'identity_check',
          version: '2026-12-10',
          acceptedAt: T0,
        } as const;
        await store.addConsent(consent);
        expect(await store.listConsents(alex.id)).toEqual([consent]);
        expect(await store.listConsents(sam.id)).toEqual([]);
      });

      it('rejects a consent for an unknown account', async () => {
        await expect(
          store.addConsent({
            accountId: 'CD-00000',
            kind: 'identity_check',
            version: 'v',
            acceptedAt: T0,
          }),
        ).rejects.toThrow();
      });
    });

    describe('tokens', () => {
      it('stores tool tokens without an account', async () => {
        const token = { token: 'tok-tool', kind: 'tool', accountId: null, expiresAt: T0 } as const;
        await store.putToken(token);
        expect(await store.getToken('tok-tool', T0 - 1)).toEqual(token);
      });

      it('stores session tokens for an account', async () => {
        await store.createAccount(alex);
        const token = {
          token: 'tok-session',
          kind: 'session',
          accountId: alex.id,
          expiresAt: T0,
        } as const;
        await store.putToken(token);
        expect(await store.getToken('tok-session', T0 - 1)).toEqual(token);
      });

      it('treats a token as expired from its expiry time', async () => {
        await store.putToken({ token: 't', kind: 'tool', accountId: null, expiresAt: T0 });
        expect(await store.getToken('t', T0)).toBeNull();
        expect(await store.getToken('missing', T0 - 1)).toBeNull();
      });

      it('deletes a token', async () => {
        await store.putToken({ token: 't', kind: 'tool', accountId: null, expiresAt: T0 });
        await store.deleteToken('t');
        await store.deleteToken('never-existed');
        expect(await store.getToken('t', T0 - 1)).toBeNull();
      });
    });

    describe('one-time codes', () => {
      beforeEach(async () => {
        await store.createAccount(alex);
      });

      it('keeps one code per account, replacing the earlier one', async () => {
        await store.putOtp({ accountId: alex.id, code: '111111', expiresAt: T0 });
        await store.putOtp({ accountId: alex.id, code: '222222', expiresAt: T0 + 1000 });
        expect(await store.getOtp(alex.id, T0)).toEqual({
          accountId: alex.id,
          code: '222222',
          expiresAt: T0 + 1000,
        });
      });

      it('treats a code as expired from its expiry time, and deletes it', async () => {
        await store.putOtp({ accountId: alex.id, code: '111111', expiresAt: T0 });
        expect(await store.getOtp(alex.id, T0)).toBeNull();
        await store.putOtp({ accountId: alex.id, code: '111111', expiresAt: T0 + 10 });
        await store.deleteOtp(alex.id);
        expect(await store.getOtp(alex.id, T0)).toBeNull();
      });

      it('rejects a code for an unknown account', async () => {
        await expect(
          store.putOtp({ accountId: 'CD-00000', code: '111111', expiresAt: T0 }),
        ).rejects.toThrow();
      });
    });

    it('purges expired tokens and codes only', async () => {
      await store.createAccount(alex);
      await store.createAccount(sam);
      await store.putToken({ token: 'old', kind: 'tool', accountId: null, expiresAt: T0 });
      await store.putToken({ token: 'new', kind: 'tool', accountId: null, expiresAt: T0 + 1 });
      await store.putOtp({ accountId: alex.id, code: '111111', expiresAt: T0 - 5 });
      await store.putOtp({ accountId: sam.id, code: '222222', expiresAt: T0 + 5 });

      expect(await store.purgeExpired(T0)).toBe(2);
      expect(await store.getToken('new', T0)).not.toBeNull();
      expect(await store.getOtp(sam.id, T0)).not.toBeNull();
      expect(await store.purgeExpired(T0)).toBe(0);
    });

    it('resets everything, after which the same data can be added again', async () => {
      await store.createAccount(alex);
      await store.addDeposit(deposit());
      await store.addConsent({
        accountId: alex.id,
        kind: 'identity_check',
        version: 'v',
        acceptedAt: T0,
      });
      await store.putToken({ token: 't', kind: 'session', accountId: alex.id, expiresAt: T0 });
      await store.putOtp({ accountId: alex.id, code: '111111', expiresAt: T0 });

      await store.resetAll();

      expect(await store.listAccounts()).toEqual([]);
      expect(await store.listDeposits(alex.id)).toEqual([]);
      expect(await store.listConsents(alex.id)).toEqual([]);
      expect(await store.getToken('t', T0 - 1)).toBeNull();
      expect(await store.getOtp(alex.id, T0 - 1)).toBeNull();

      expect((await store.createAccount(alex)).ok).toBe(true);
      await store.addDeposit(deposit());
      expect(await store.balanceCents(alex.id)).toBe(50_000);
    });
  });
}
