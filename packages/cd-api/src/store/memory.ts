import type {
  AccountPatch,
  AccountRecord,
  ApiTokenRecord,
  ConsentRecord,
  CreateAccountResult,
  DepositRecord,
  NewAccount,
  OtpRecord,
  Store,
} from './types.js';

/** In-memory Store for tests and quick local runs. Returns copies, like a real database. */
export class MemoryStore implements Store {
  private accounts = new Map<string, AccountRecord>();
  private deposits: DepositRecord[] = [];
  private consents: ConsentRecord[] = [];
  private tokens = new Map<string, ApiTokenRecord>();
  private otps = new Map<string, OtpRecord>();

  private requireAccount(id: string): void {
    if (!this.accounts.has(id)) throw new Error('Unknown account');
  }

  private byEmail(email: string): AccountRecord | undefined {
    const wanted = email.toLowerCase();
    for (const account of this.accounts.values()) {
      if (account.email.toLowerCase() === wanted) return account;
    }
    return undefined;
  }

  async createAccount(input: NewAccount): Promise<CreateAccountResult> {
    if (this.accounts.has(input.id)) return { ok: false, reason: 'id_exists' };
    if (this.byEmail(input.email)) return { ok: false, reason: 'email_exists' };
    const account: AccountRecord = {
      ...input,
      phoneVerified: false,
      licenceState: null,
      licenceNumberEnc: null,
      licenceLast3: null,
      licenceCardEnc: null,
      identityStatus: 'unchecked',
      signupStep: 'verify',
    };
    this.accounts.set(account.id, account);
    return { ok: true, account: { ...account } };
  }

  async getAccount(id: string): Promise<AccountRecord | null> {
    const account = this.accounts.get(id);
    return account ? { ...account } : null;
  }

  async findAccountByEmail(email: string): Promise<AccountRecord | null> {
    const account = this.byEmail(email);
    return account ? { ...account } : null;
  }

  async updateAccount(id: string, patch: AccountPatch): Promise<boolean> {
    const account = this.accounts.get(id);
    if (!account) return false;
    this.accounts.set(id, { ...account, ...patch });
    return true;
  }

  async listAccounts(): Promise<AccountRecord[]> {
    return [...this.accounts.values()]
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .map((a) => ({ ...a }));
  }

  async addDeposit(deposit: DepositRecord): Promise<void> {
    this.requireAccount(deposit.accountId);
    if (this.deposits.some((d) => d.id === deposit.id)) throw new Error('Duplicate deposit');
    this.deposits.push({ ...deposit });
  }

  async listDeposits(accountId: string): Promise<DepositRecord[]> {
    return this.deposits
      .filter((d) => d.accountId === accountId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((d) => ({ ...d }));
  }

  async balanceCents(accountId: string): Promise<number> {
    return this.deposits
      .filter((d) => d.accountId === accountId && d.status === 'received')
      .reduce((sum, d) => sum + d.amountCents, 0);
  }

  async addConsent(consent: ConsentRecord): Promise<void> {
    this.requireAccount(consent.accountId);
    this.consents.push({ ...consent });
  }

  async listConsents(accountId: string): Promise<ConsentRecord[]> {
    return this.consents.filter((c) => c.accountId === accountId).map((c) => ({ ...c }));
  }

  async putToken(token: ApiTokenRecord): Promise<void> {
    this.tokens.set(token.token, { ...token });
  }

  async getToken(token: string, now: number): Promise<ApiTokenRecord | null> {
    const found = this.tokens.get(token);
    return found && found.expiresAt > now ? { ...found } : null;
  }

  async deleteToken(token: string): Promise<void> {
    this.tokens.delete(token);
  }

  async putOtp(otp: OtpRecord): Promise<void> {
    this.requireAccount(otp.accountId);
    this.otps.set(otp.accountId, { ...otp });
  }

  async getOtp(accountId: string, now: number): Promise<OtpRecord | null> {
    const found = this.otps.get(accountId);
    return found && found.expiresAt > now ? { ...found } : null;
  }

  async deleteOtp(accountId: string): Promise<void> {
    this.otps.delete(accountId);
  }

  async purgeExpired(now: number): Promise<number> {
    let removed = 0;
    for (const map of [this.tokens, this.otps] as Map<string, { expiresAt: number }>[]) {
      for (const [key, value] of map) {
        if (value.expiresAt <= now) {
          map.delete(key);
          removed++;
        }
      }
    }
    return removed;
  }

  async resetAll(): Promise<void> {
    this.accounts.clear();
    this.deposits = [];
    this.consents = [];
    this.tokens.clear();
    this.otps.clear();
  }
}
