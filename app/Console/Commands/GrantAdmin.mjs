import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openAccounts } from '../../Models/AccountStore.mjs';
import { normalizeEmail, validEmail } from '../../Services/Credentials.mjs';
import { databasePaths } from '../../../config/database.mjs';

export function grantAdmin(email, { filename = databasePaths().filename } = {}) {
  if (typeof email !== 'string' || email !== normalizeEmail(email) || !validEmail(email)) throw new Error('Enter the exact lowercase account email');
  if (!existsSync(filename)) throw new Error('Account database not found');
  const lookup = new DatabaseSync(filename, { readOnly: true });
  let account;
  try { account = lookup.prepare('SELECT id FROM users WHERE email = ? COLLATE BINARY').get(email); }
  finally { lookup.close(); }
  if (!account) throw new Error(`Account not found: ${email}`);
  const store = openAccounts({ filename });
  try {
    const result = store.grantAdmin(account.id, email);
    if (!result) throw new Error('The account changed before the grant; nothing was promoted');
    return result;
  } finally { store.close(); }
}
