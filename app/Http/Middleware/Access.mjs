export const ready = context => context.user?.emailVerifiedAt != null;
export const maintenanceBlocks = (user, maintenance) => Boolean(user && maintenance?.enabled && user.role !== 'admin');
export const destination = (user, maintenance) => maintenanceBlocks(user, maintenance) ? '/maintenance' : user?.emailVerifiedAt != null ? '/dashboard' : '/verify-email';
export const canAdminister = context => ready(context) && context.user.role === 'admin';

export function accessGranted(access, context) {
  switch (access) {
    case 'public': return true;
    case 'guest': return !context.user;
    case 'signed-in': return Boolean(context.user);
    case 'unverified': return Boolean(context.user) && !ready(context);
    case 'verified': return ready(context);
    case 'admin': return canAdminister(context);
    default: return false;
  }
}
