import { openAccounts } from '../Models/AccountStore.mjs';
import { appModuleCatalog } from '../../modules/index.mjs';
import { addModuleFields } from './ModuleCatalog.mjs';
import { acceptablePassword, checkPassword, cleanName, hashPassword, normalizeEmail, validEmail, validName } from './Credentials.mjs';
import { AuthError, themes } from './AccountTypes.mjs';

export { AuthError, themes } from './AccountTypes.mjs';

const hour = 60 * 60 * 1000;
const duplicateEmail = () => new AuthError({ email: 'That email address is already in use.' });
const badPassword = () => new AuthError({ currentPassword: 'The current password is incorrect.' });
const stale = () => new AuthError({ currentPassword: 'Sign in again to continue.' });
const publicAccount = row => row ? { id: row.id, name: row.name, email: row.email, theme: row.theme, createdAt: row.createdAt,
  emailVerifiedAt: row.verifiedAt, role: row.role, status: row.status, invited: row.invitedAt != null } : null;
const strong = value => {
  if (!acceptablePassword(value)) throw new AuthError({ password: 'Use a password between 12 and 128 characters.' });
};

export function createAuth({ database = ':memory:', clock = Date.now, sessionTtl = 12 * hour, rememberTtl = 30 * 24 * hour,
  resetTtl = 30 * 60 * 1000, verificationTtl = 24 * hour, moduleCatalog = appModuleCatalog, migrateSchema = true } = {}) {
  if (![sessionTtl, rememberTtl, resetTtl, verificationTtl].every(v => Number.isSafeInteger(v) && v > 0)) throw new TypeError('Invalid account expiration');
  const store = openAccounts({ filename: database, now: clock, sessionTtl, rememberTtl, moduleCatalog, migrateSchema });
  const account = id => publicAccount(store.byId(id));
  function session(token) {
    const value = store.session(token);
    return value ? { ...value, user: publicAccount(value.user) } : null;
  }
  function startSession(id, remember = false, expectedHash = null) {
    const result = store.startSession(id, { remember, expectedHash });
    return result ? { ...result, user: account(id) } : null;
  }
  function link(user, kind, ttl) {
    const token = user && store.issueToken(user.id, kind, ttl, user.email);
    return token ? { token, email: user.email } : null;
  }
  async function recheck(token, password) {
    const current = session(token);
    const row = current && store.byId(current.user.id);
    if (!row || !await checkPassword(password, row.hash)) throw badPassword();
    return { current, hash: row.hash };
  }
  const auth = {
    close: store.close, account, session, startSession, endSession: store.logout, countSessions: store.countSessions,
    settings: store.admin.settings,
    maintenance: store.admin.maintenance,
    branding: store.admin.branding,
    brandPalette: store.admin.brandPalette,
    brandAsset: store.admin.brandAsset,
    moduleFlags: store.admin.moduleFlags,
    admin(token) {
      const access = store.admin.forSession(session(token)?.id);
      const message = user => ({ kind: user.invited ? 'invite' : 'verify', link: link(user, user.invited ? 'reset' : 'verify', verificationTtl) });
      return {
        ...access,
        invite(values) { const user = access.invite(values); return { user, ...message(user) }; },
        requestUserEmail(id) { return message(access.requestUserEmail(id)); },
      };
    },
    async register({ name, email, password }) {
      name = cleanName(name); email = normalizeEmail(email);
      const errors = {};
      if (!validName(name)) errors.name = 'Enter a name of up to 80 characters.';
      if (!validEmail(email)) errors.email = 'Enter a valid email address.';
      if (!acceptablePassword(password)) errors.password = 'Use a password between 12 and 128 characters.';
      if (Object.keys(errors).length) throw new AuthError(errors);
      const user = store.register({ name, email, hash: await hashPassword(password) });
      if (!user) throw duplicateEmail();
      return publicAccount(user);
    },
    async authenticate(email, password, { remember = false } = {}) {
      const address = normalizeEmail(email);
      const found = validEmail(address) ? store.byEmail(address) : null;
      return await checkPassword(password, found?.hash) && found ? startSession(found.id, remember, found.hash) : null;
    },
    revokeOtherSessions(token) {
      const current = session(token);
      return current ? store.revokeOthers(current.user.id, current.id) : 0;
    },
    updateProfile(token, { name, theme }) {
      const current = session(token);
      if (!current) return null;
      if (name != null) { name = cleanName(name); if (!validName(name)) throw new AuthError({ name: 'Enter a name of up to 80 characters.' }); }
      if (theme != null && !themes.includes(theme)) throw new AuthError({ theme: 'Pick a supported appearance.' });
      return store.updateProfile(current.user.id, current.id, { name, theme }) ? account(current.user.id) : null;
    },
    async changeEmail(id, email, password, token) {
      email = normalizeEmail(email);
      if (!validEmail(email)) throw new AuthError({ email: 'Enter a valid email address.' });
      const row = store.byId(id);
      if (!await checkPassword(password, row?.hash)) throw badPassword();
      const current = token ? session(token) : null;
      if (token && current?.user.id !== id) throw stale();
      const result = store.changeEmail(id, current?.id, row.hash, email);
      if (result?.duplicate) throw duplicateEmail();
      if (!result) throw stale();
      return publicAccount(result.user);
    },
    async changePassword(token, password, next) {
      strong(next);
      const { current, hash } = await recheck(token, password);
      const changed = store.changePassword(current.user.id, current.id, hash, await hashPassword(next), current.remember);
      if (!changed) throw stale();
      return changed;
    },
    async deleteAccount(token, password) {
      const { current, hash } = await recheck(token, password);
      if (!store.deleteAccount(current.user.id, current.id, hash)) throw stale();
    },
    createVerification(id) { const user = account(id); return user?.emailVerifiedAt == null ? link(user, 'verify', verificationTtl) : null; },
    createPasswordReset(email) {
      const user = publicAccount(store.byEmail(email));
      return user?.status === 'active' ? link(user, 'reset', resetTtl) : null;
    },
    isInvitation(token) { const id = store.tokenUser(token, 'reset'); return !!id && account(id)?.invited === true; },
    tokenAvailable(token, purpose, id) {
      const owner = store.tokenUser(token, purpose);
      return !!owner && (!id || id === owner);
    },
    verifyEmail(token, id, sessionId) {
      const owner = store.tokenUser(token, 'verify');
      return owner && (!id || id === owner) && store.verifyEmail(token, owner, sessionId) ? account(owner) : null;
    },
    async resetPassword(token, next) {
      strong(next);
      return store.tokenUser(token, 'reset') ? store.resetPassword(token, await hashPassword(next)) : false;
    },
  };
  try { return addModuleFields(auth, moduleCatalog.build('accountServices', { store, session, recheck, account }), 'account services'); }
  catch (error) { store.close(); throw error; }
}
