# Module management

A **package** is an independently released repository under `modules/<id>`. A **feature** is a stable ID owned by that package and managed in **Administration → Modules**. For example, the Administration package owns independent Users, Sessions, Branding, and System features. The UI does not install code or toggle packages as a group.

[The installed catalog](./modules/index.mjs) loads only the IDs in [`modules/installed.json`](./modules/installed.json), each from its own `modules/<id>/module.mjs`. Adding a directory, a Git submodule, or a database row does not register code on its own. Publish the module commit first, pin it with `npm run modules:add`, and add its ID to the list. Use `npm run modules:init` to restore missing pins and `npm run modules:check` to validate a development checkout. Release preflight checks the exact file paths and clean Git pins without loading module code.

## Package contract

Each `module.mjs` default-exports one object. Use the directory's kebab-case ID, a human-readable title, a version (default `1.0.0`), and a non-empty `features` array. Keep published feature IDs stable: the database stores feature settings by ID. Other named exports can remain for existing integrations or tests. Use the lifecycle inputs below instead of importing the assembled app or catalog back into a package manifest.

```js
export default {
  id: 'reporting', title: 'Reporting', version: '1.0.0',
  features: [{
    id: 'reports', title: 'Reports', area: 'admin', defaultEnabled: false,
    dependsOn: ['admin-overview'],
    optionalDependsOn: ['event-ticketing'],
    native: [{
      path: '/admin/reports/status', methods: ['GET'], access: 'admin',
      handle(ctx) { ctx.res.end('Available'); },
    }],
  }],
};
```

Use `pages` for Wire Node components and `native` for HTTP handlers or WebSocket routes. Declare an access policy on each route. The registry validates route ownership and ambiguity, protects platform paths, and only permits a navigation link to a concrete GET route owned by that feature. Browser, component update, API, and WebSocket dispatch use the same feature flags. Handlers still check record ownership and permissions for their operations.

A `required` feature cannot be disabled or depend on a switchable feature. A hard `dependsOn` entry must exist and be enabled before the feature can run; the manager blocks disabling a prerequisite of another active feature. An `optionalDependsOn` entry can be missing or disabled. Use `ctx.modules.row(featureId).dependencies` to inspect the integration's current status. Disabling a feature preserves its stored data and does not uninstall its package. If a database already has passkey or API-token tables, keep the corresponding providers installed so password resets can still revoke those credentials.

## Optional lifecycle contributions

The same catalog supplies the stages below. Factories and migrations are synchronous; the controllers and services they return may handle asynchronous work. Factory keys must be unique within their stage and cannot replace host fields.

| Manifest member | Contract |
| --- | --- |
| `migrations` | Map of globally unique migration numbers to synchronous `up(db)` functions. Numbers 1–6 belong to Baseplate. Migrations run in number order in one SQLite transaction, including packages with disabled features. Linked workers open the existing schema without applying migrations. Make each migration safe to repeat and preserve existing data. |
| `models` | Keyed factories receiving `{ db, now, transaction, startSession }`. Define database access inside the owning package instead of editing `AccountStore`. |
| `accountServices` | Keyed factories receiving `{ store, account, session, recheck }`. Use them for account-aware services and to expose packaged models to controllers. |
| `configuration` | Keyed factories receiving process environment variables. Return server-only settings, never component props or state. |
| `integrations` | Keyed factories receiving server settings, for constructing integrations or rejecting bad configuration before the database is opened. |
| `runtime` | Receives server settings, prepared integrations, and host services such as `auth`, `web`, `rate` and `sendMail`. Return optional `services`, `context`, `closeSockets`, and `close`. Runtime setup is per installed package, not per feature switch. Feature-owned request handlers must still pass the registry's enablement check. |
| `workerIdentity` | Returns an array of strings for deployment settings workers must agree on. The keyed fingerprint binds these settings to the installed application source, package versions, route and feature policy, and migration numbers. Only the fingerprint is sent. Restart the main process and linked workers together after deploying a new build. |
| `providers`, `resources` | Foundation extension points for account mail and reserved shell assets. Use feature-owned routes for ordinary feature assets so a disabled feature cannot serve them. |

See [Workspace](./modules/workspace/module.mjs) for component and controller registration, [Public Site](./modules/public-site/module.mjs) for data and migrations, and [Gate Turnstile](./modules/gate-turnstile/module.mjs) for optional dependencies and external integrations.
