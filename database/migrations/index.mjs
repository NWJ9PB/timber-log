import { up as createAccounts } from './001_create_accounts.mjs';
import { up as addRoles } from './002_add_account_roles.mjs';
import { up as addAdministration } from './003_add_administration.mjs';
import { up as addSharedRuntime } from './004_add_shared_runtime.mjs';
import { up as addModuleStates } from './005_add_module_states.mjs';
import { up as addMaintenance } from './006_add_maintenance.mjs';
import { up as addWorkspaceBranding } from './007_add_workspace_branding.mjs';
import { up as addColorwayPresets } from './008_add_colorway_presets.mjs';
import { up as addColorwaySurfaces } from './009_add_colorway_surfaces.mjs';

export function migrate(db, transaction) {
  transaction(() => {
    createAccounts(db);
    addRoles(db);
    addAdministration(db);
    addSharedRuntime(db);
    addModuleStates(db);
    addMaintenance(db);
    addWorkspaceBranding(db);
    addColorwayPresets(db);
    addColorwaySurfaces(db);
  });
}
