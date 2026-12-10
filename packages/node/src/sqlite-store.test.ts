import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { describeStoreContract } from '@cdfg/cd-api/testing';
import { SCHEMA_VERSION, SqliteStore } from './sqlite-store.js';

describeStoreContract('SqliteStore', () => SqliteStore.open(':memory:'));

describe('SqliteStore file handling', () => {
  const dirs: string[] = [];
  const tempDb = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cdfg-store-'));
    dirs.push(dir);
    return join(dir, 'test.sqlite');
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const account = {
    id: 'CD-10001',
    fullName: 'Alex Citizen',
    email: 'alex@example.com',
    mobileE164: '+61412345678',
    passwordHash: 'h',
    passwordSalt: 's',
    createdAt: 1,
  };

  it('keeps data across reopening, and migrates only once', async () => {
    const path = tempDb();
    const first = SqliteStore.open(path);
    expect(first.schemaVersion()).toBe(SCHEMA_VERSION);
    await first.createAccount(account);
    first.close();

    const second = SqliteStore.open(path);
    expect(second.schemaVersion()).toBe(SCHEMA_VERSION);
    expect((await second.getAccount(account.id))?.fullName).toBe('Alex Citizen');
    second.close();
  });

  it('refuses a database from a newer build', () => {
    const path = tempDb();
    const raw = new DatabaseSync(path);
    raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    raw.close();
    expect(() => SqliteStore.open(path)).toThrow(/newer than this build/);
  });

  it('stores booleans as 0/1 and timestamps as integers', async () => {
    const path = tempDb();
    const store = SqliteStore.open(path);
    await store.createAccount(account);
    await store.updateAccount(account.id, { phoneVerified: true });
    store.close();

    const raw = new DatabaseSync(path);
    expect(raw.prepare('SELECT phone_verified, created_at FROM accounts').get()).toEqual({
      phone_verified: 1,
      created_at: 1,
    });
    raw.close();
  });
});
