import { html } from '../../../packages/wire-node/src/index.mjs';
import { destination, maintenanceBlocks } from '../../../app/Http/Middleware/Access.mjs';
import { page, redirect } from '../../../app/Http/Middleware/WebSecurity.mjs';
import { authenticationBanner, layout } from '../../../resources/views/layouts/app.mjs';

export function maintenanceScreen(context) {
  if (!maintenanceBlocks(context.user, context.maintenance)) return redirect(context.res, destination(context.user, context.maintenance));
  context.res.setHeader('Retry-After', '60');
  const message = context.maintenance.message || 'We’re performing maintenance. Please check back shortly.';
  return page(context.res, 503, layout({ title: 'Under maintenance', context: { ...context, guestLayout: true },
    content: html`<section class="auth-card" aria-labelledby="maintenance-heading">${authenticationBanner(context)}<div class="eyebrow">WORKSPACE PAUSED</div>
      <h1 id="maintenance-heading">Under maintenance</h1>
      <p class="subtle-text maintenance-note">${message}</p>
      <p class="auth-switch">You’re signed in. When maintenance is over, you can continue without signing in again.</p>
      <div class="form-grid"><a class="button primary" href="/maintenance">Check again</a></div>
    </section>`,
  }));
}