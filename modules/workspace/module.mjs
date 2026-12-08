import { Appearance, Dashboard, Profile } from './components/AccountPages.mjs';
import { redirect } from '../../app/Http/Middleware/WebSecurity.mjs';

const view = (path, name, component, title) => ({ path, name, component, title, access: 'verified' });
function form(path, access, methods = ['GET', 'POST']) {
  return { path, access, methods, handle(ctx, { workspaceController }) {
    return ctx.req.method === 'POST' ? workspaceController.submit(path, ctx) : workspaceController.view(path, ctx);
  } };
}

export const workspace = [
  {
    id: 'dashboard', title: 'Dashboard', area: 'workspace', required: true, dependsOn: ['authentication'],
    description: 'The signed-in workspace and account overview.',
    pages: [view('/dashboard', 'dashboard', Dashboard, 'Dashboard')],
    navigation: [{ path: '/dashboard', label: 'Dashboard', icon: 'grid' }],
  },
  {
    id: 'account-settings', title: 'Account settings', area: 'workspace', required: true, dependsOn: ['authentication'],
    description: 'Profile, email, password, appearance and personal session controls.',
    pages: [view('/settings/profile', 'profile-settings', Profile, 'Profile settings'), view('/settings/appearance', 'appearance-settings', Appearance, 'Appearance settings')],
    navigation: [{ path: '/settings', label: 'Settings', icon: 'sliders', match: 'prefix', navigate: true }],
    native: [
      { path: '/settings', methods: ['GET'], access: 'verified', handle: ctx => redirect(ctx.res, '/settings/profile') },
      form('/settings/password', 'verified'),
      form('/settings/email', 'signed-in'),
      form('/settings/sessions/revoke', 'verified', ['POST']),
      form('/settings/account/delete', 'verified', ['POST']),
    ],
  },
];
