import { createModuleRegistry } from '../app/Services/ModuleRegistry.mjs';
import { authentication } from './authentication/module.mjs';
import { workspace } from './workspace/module.mjs';
import { administration } from './administration/module.mjs';

// This trusted manifest is the installation boundary for application modules.
export const appModules = createModuleRegistry([authentication, ...workspace, ...administration]);
