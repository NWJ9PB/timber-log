import { createModuleCatalog } from '../app/Services/ModuleCatalog.mjs';
import { loadInstalledModules } from './install-list.mjs';

// The explicit install list is shared with Git preflight; each ID resolves to its own module.mjs.
export const modulePackages = await loadInstalledModules(new URL('./', import.meta.url));
export const appModuleCatalog = createModuleCatalog(modulePackages);
export const appModules = appModuleCatalog.registry;
