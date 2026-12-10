import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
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
} from '@cdfg/cd-api';

/**
 * Store backed by Node's built-in SQLite (DESIGN §12). One file, opened by one process.
 * node:sqlite is synchronous, so each method runs to completion before another starts.
 */

/** Schema migrations, applied in order; PRAGMA user_version records how many have run. */
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE accounts (
    id                 TEXT PRIMARY KEY,
    full_name          TEXT NOT NULL,
    email              TEXT NOT NULL UNIQUE COLLATE NOCASE,
    mobile_e164        TEXT NOT NULL,
    phone_verified     INTEGER NOT NULL DEFAULT 0,
    password_hash      TEXT NOT NULL,
    password_salt      TEXT NOT NULL,
    licence_state      TEXT,
    licence_number_enc TEXT,
    licence_last3      TEXT,
    licence_card_enc   TEXT,
    identity_status    TEXT NOT NULL DEFAULT 'unchecked',
    signup_step        TEXT NOT NULL DEFAULT 'verify',
    created_at         INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE deposits (
    id           TEXT PRIMARY KEY,
    account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    method       TEXT NOT NULL,
    reference    TEXT NOT NULL,
    status       TEXT NOT NULL,
    created_at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX deposits_by_account ON deposits(account_id, created_at);

  CREATE TABLE consents (
    account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    version     TEXT NOT NULL,
    accepted_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX consents_by_account ON consents(account_id);

  CREATE TABLE api_tokens (
    token      TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE otps (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    code       TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

type Row = Record<string, unknown>;

const PATCH_COLUMNS = {
  phoneVerified: 'phone_verified',
  licenceState: 'licence_state',
  licenceNumberEnc: 'licence_number_enc',
  licenceLast3: 'licence_last3',
  licenceCardEnc: 'licence_card_enc',
  identityStatus: 'identity_status',
  signupStep: 'signup_step',
} as const satisfies Record<keyof AccountPatch, string>;

const nullableText = (value: unknown) => (value === null ? null : String(value));

function toAccount(row: Row): AccountRecord {
  return {
    id: String(row.id),
    fullName: String(row.full_name),
    email: String(row.email),
    mobileE164: String(row.mobile_e164),
    phoneVerified: row.phone_verified === 1,
    passwordHash: String(row.password_hash),
    passwordSalt: String(row.password_salt),
    licenceState: nullableText(row.licence_state) as AccountRecord['licenceState'],
    licenceNumberEnc: nullableText(row.licence_number_enc),
    licenceLast3: nullableText(row.licence_last3),
    licenceCardEnc: nullableText(row.licence_card_enc),
    identityStatus: String(row.identity_status) as AccountRecord['identityStatus'],
    signupStep: String(row.signup_step) as AccountRecord['signupStep'],
    createdAt: Number(row.created_at),
  };
}

function toDeposit(row: Row): DepositRecord {
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    amountCents: Number(row.amount_cents),
    method: String(row.method) as DepositRecord['method'],
    reference: String(row.reference),
    status: String(row.status) as DepositRecord['status'],
    createdAt: Number(row.created_at),
  };
}

export class SqliteStore implements Store {
  private constructor(private readonly db: DatabaseSync) {}

  /** Opens (creating if needed) and migrates the database. Use ':memory:' for tests. */
  static open(path: string): SqliteStore {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON');
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
    const store = new SqliteStore(db);
    store.migrate();
    return store;
  }

  close(): void {
    this.db.close();
  }

  /** The schema version recorded in the file. */
  schemaVersion(): number {
    return Number(this.get('PRAGMA user_version')?.user_version);
  }

  private migrate(): void {
    const current = this.schemaVersion();
    if (current > MIGRATIONS.length) {
      throw new Error(
        `Database schema version ${current} is newer than this build (${MIGRATIONS.length})`,
      );
    }
    MIGRATIONS.slice(current).forEach((sql, i) => {
      this.transaction(() => {
        this.db.exec(sql);
        this.db.exec(`PRAGMA user_version = ${current + i + 1}`);
      });
    });
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  async createAccount(input: NewAccount): Promise<CreateAccountResult> {
    return this.transaction(() => {
      if (this.get('SELECT 1 FROM accounts WHERE id = ?', input.id)) {
        return { ok: false, reason: 'id_exists' } as const;
      }
      if (this.get('SELECT 1 FROM accounts WHERE email = ?', input.email)) {
        return { ok: false, reason: 'email_exists' } as const;
      }
      this.run(
        `INSERT INTO accounts (id, full_name, email, mobile_e164, password_hash, password_salt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        input.id,
        input.fullName,
        input.email,
        input.mobileE164,
        input.passwordHash,
        input.passwordSalt,
        input.createdAt,
      );
      const row = this.get('SELECT * FROM accounts WHERE id = ?', input.id);
      if (!row) throw new Error('Account insert failed');
      return { ok: true, account: toAccount(row) } as const;
    });
  }

  async getAccount(id: string): Promise<AccountRecord | null> {
    const row = this.get('SELECT * FROM accounts WHERE id = ?', id);
    return row ? toAccount(row) : null;
  }

  async findAccountByEmail(email: string): Promise<AccountRecord | null> {
    const row = this.get('SELECT * FROM accounts WHERE email = ?', email);
    return row ? toAccount(row) : null;
  }

  async updateAccount(id: string, patch: AccountPatch): Promise<boolean> {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    for (const [key, column] of Object.entries(PATCH_COLUMNS)) {
      if (!(key in patch)) continue;
      const value = patch[key as keyof AccountPatch];
      sets.push(`${column} = ?`);
      values.push(typeof value === 'boolean' ? Number(value) : (value ?? null));
    }
    if (sets.length === 0) return Boolean(this.get('SELECT 1 FROM accounts WHERE id = ?', id));
    return this.run(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`, ...values, id) === 1;
  }

  async listAccounts(): Promise<AccountRecord[]> {
    return this.all('SELECT * FROM accounts ORDER BY created_at DESC, id DESC').map(toAccount);
  }

  async addDeposit(d: DepositRecord): Promise<void> {
    this.run(
      `INSERT INTO deposits (id, account_id, amount_cents, method, reference, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      d.id,
      d.accountId,
      d.amountCents,
      d.method,
      d.reference,
      d.status,
      d.createdAt,
    );
  }

  async listDeposits(accountId: string): Promise<DepositRecord[]> {
    return this.all(
      'SELECT * FROM deposits WHERE account_id = ? ORDER BY created_at, rowid',
      accountId,
    ).map(toDeposit);
  }

  async balanceCents(accountId: string): Promise<number> {
    const row = this.get(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM deposits
       WHERE account_id = ? AND status = 'received'`,
      accountId,
    );
    return Number(row?.total ?? 0);
  }

  async addConsent(c: ConsentRecord): Promise<void> {
    this.run(
      'INSERT INTO consents (account_id, kind, version, accepted_at) VALUES (?, ?, ?, ?)',
      c.accountId,
      c.kind,
      c.version,
      c.acceptedAt,
    );
  }

  async listConsents(accountId: string): Promise<ConsentRecord[]> {
    return this.all(
      'SELECT * FROM consents WHERE account_id = ? ORDER BY accepted_at, rowid',
      accountId,
    ).map((row) => ({
      accountId: String(row.account_id),
      kind: String(row.kind) as ConsentRecord['kind'],
      version: String(row.version),
      acceptedAt: Number(row.accepted_at),
    }));
  }

  async putToken(t: ApiTokenRecord): Promise<void> {
    this.run(
      `INSERT OR REPLACE INTO api_tokens (token, kind, account_id, expires_at) VALUES (?, ?, ?, ?)`,
      t.token,
      t.kind,
      t.accountId,
      t.expiresAt,
    );
  }

  async getToken(token: string, now: number): Promise<ApiTokenRecord | null> {
    const row = this.get('SELECT * FROM api_tokens WHERE token = ? AND expires_at > ?', token, now);
    if (!row) return null;
    return {
      token: String(row.token),
      kind: String(row.kind) as ApiTokenRecord['kind'],
      accountId: nullableText(row.account_id),
      expiresAt: Number(row.expires_at),
    };
  }

  async deleteToken(token: string): Promise<void> {
    this.run('DELETE FROM api_tokens WHERE token = ?', token);
  }

  async putOtp(o: OtpRecord): Promise<void> {
    this.run(
      'INSERT OR REPLACE INTO otps (account_id, code, expires_at) VALUES (?, ?, ?)',
      o.accountId,
      o.code,
      o.expiresAt,
    );
  }

  async getOtp(accountId: string, now: number): Promise<OtpRecord | null> {
    const row = this.get(
      'SELECT * FROM otps WHERE account_id = ? AND expires_at > ?',
      accountId,
      now,
    );
    if (!row) return null;
    return {
      accountId: String(row.account_id),
      code: String(row.code),
      expiresAt: Number(row.expires_at),
    };
  }

  async deleteOtp(accountId: string): Promise<void> {
    this.run('DELETE FROM otps WHERE account_id = ?', accountId);
  }

  async purgeExpired(now: number): Promise<number> {
    return this.transaction(
      () =>
        this.run('DELETE FROM api_tokens WHERE expires_at <= ?', now) +
        this.run('DELETE FROM otps WHERE expires_at <= ?', now),
    );
  }

  async resetAll(): Promise<void> {
    this.transaction(() => {
      for (const table of ['otps', 'api_tokens', 'consents', 'deposits', 'accounts']) {
        this.db.exec(`DELETE FROM ${table}`);
      }
    });
  }
}
