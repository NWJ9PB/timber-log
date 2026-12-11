import { up as createAccounts } from './001_create_accounts.mjs';
import { up as addRoles } from './002_add_account_roles.mjs';
import { up as addAdministration } from './003_add_administration.mjs';
import { up as addSharedRuntime } from './004_add_shared_runtime.mjs';
import { up as addModuleStates } from './005_add_module_states.mjs';
import { up as addMaintenance } from './006_add_maintenance.mjs';
import { appModuleCatalog } from '../../modules/index.mjs';

export function migrate(db, transaction, catalog = appModuleCatalog) {
  transaction(() => {
    createAccounts(db);
    addRoles(db);
    addAdministration(db);
    addSharedRuntime(db);
    addModuleStates(db);
    addMaintenance(db);
    for (const { number, up } of catalog.migrations) {
      const result = up(db);
      if (typeof result?.then === 'function' || typeof result?.next === 'function') throw new TypeError(`Module migration ${number} must be synchronous`);
    }
  });
}
