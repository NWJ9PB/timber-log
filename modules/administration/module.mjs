import { AdminInvite, AdminUser, AdminUsers } from '../../app/Livewire/Admin/UserPages.mjs';
import { AdminActivity, AdminOverview, AdminSessions, AdminSystem, AdminWorkspace } from '../../app/Livewire/Admin/ConsolePages.mjs';
import { ModuleManager } from '../../app/Livewire/Admin/ModuleManager.mjs';
import { MaintenanceManager } from '../../app/Livewire/Admin/MaintenanceManager.mjs';
import { Branding } from '../../app/Livewire/Admin/Branding.mjs';

const page = (path, name, component, title) => ({ path, name, component, title, access: 'admin' });
const navigation = (path, label, icon, match) => [{ path, label, icon, match }];
const module = (id, title, description, extras) => ({ id, title, description, area: 'admin', dependsOn: ['admin-overview'], ...extras });

export const administration = [
  module('admin-overview', 'Administration overview', 'Administrator home and server status.', {
    required: true, dependsOn: ['dashboard'], pages: [page('/admin', 'admin-overview', AdminOverview, 'Administration')],
    navigation: navigation('/admin', 'Admin', 'lock'),
  }),
  module('users', 'Users', 'Invite, search and manage accounts and roles.', {
    pages: [page('/admin/users', 'admin-users', AdminUsers, 'Users'), page('/admin/users/invite', 'admin-invite', AdminInvite, 'Invite user'),
      page('/admin/users/:id', 'admin-user', AdminUser, 'User details')], navigation: navigation('/admin/users', 'Users', 'user', 'prefix'),
  }),
  module('sessions', 'Sessions', 'Inspect and revoke application sessions.', {
    dependsOn: ['users'], pages: [page('/admin/sessions', 'admin-sessions', AdminSessions, 'Sessions')],
    navigation: navigation('/admin/sessions', 'Sessions', 'monitor'),
  }),
  module('activity', 'Activity', 'Browse the administrative audit trail. Recording continues even if this view is disabled.', {
    pages: [page('/admin/activity', 'admin-activity', AdminActivity, 'Activity')], navigation: navigation('/admin/activity', 'Activity', 'activity'),
  }),
  module('workspace-settings', 'Workspace settings', 'Change the workspace name and public registration settings.', {
    pages: [page('/admin/settings', 'admin-workspace', AdminWorkspace, 'Workspace settings')], navigation: navigation('/admin/settings', 'Workspace', 'sliders'),
  }),
  module('branding', 'Branding', 'Configure workspace icons, authentication banners, sidebar branding, and colorways.', {
    pages: [page('/admin/branding', 'admin-branding', Branding, 'Branding')], navigation: navigation('/admin/branding', 'Branding', 'sun'),
  }),
  module('system', 'System', 'Inspect server usage and run database maintenance.', {
    pages: [page('/admin/system', 'admin-system', AdminSystem, 'System')], navigation: navigation('/admin/system', 'System', 'monitor'),
  }),
  module('maintenance', 'Maintenance', 'Pause workspace access after sign-in while keeping administrator controls available.', {
    required: true, pages: [page('/admin/maintenance', 'admin-maintenance', MaintenanceManager, 'Maintenance')],
    navigation: navigation('/admin/maintenance', 'Maintenance', 'sliders'),
  }),
  module('module-manager', 'Module management', 'Control installed module availability and inspect dependencies.', {
    required: true, pages: [page('/admin/modules', 'admin-modules', ModuleManager, 'Module management')],
    navigation: navigation('/admin/modules', 'Modules', 'module'),
  }),
];
