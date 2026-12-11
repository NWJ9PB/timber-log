# Working on Baseplate

These instructions apply throughout this repository. [README.md](./README.md) covers setup and deployment; [FEATURES.md](./FEATURES.md) describes the component runtime.

## Keep the boilerplate reusable

- **Baseplate is the application boilerplate. Wire Node is its component runtime.** Keep `@wire-node/core`, `@wire-node/core/testing`, the `wire-node` CLI, `wire:` directives, and `WIRE_*` settings compatible. An application rename is not a package or protocol rename.
- Baseplate is the default name for new installs. Use the saved workspace name in pages, emails, and startup messages. Do not overwrite an existing workspace's name, uploaded artwork, or colorways during setup or migration.
- Put product-specific behavior in an application module, not in the framework. Workspace branding is shared; Light, Dark, and System appearance are per-account choices.

## Where changes belong

- Start at [public/index.mjs](./public/index.mjs) for process startup and [bootstrap/app.mjs](./bootstrap/app.mjs) for application wiring. The app uses Node.js ES modules (`.mjs`); it is not a PHP or Blade project.
- For a new page, follow [the workspace module](./modules/workspace/module.mjs). Put the component under `app/Livewire/`, declare the route's access policy and navigation in its module, and register new modules in [modules/index.mjs](./modules/index.mjs). Do not bypass the registry with a second route.
- Keep each new application module in its own Git repository. Publish the module commit first, then use `npm run modules:add -- <name> <repository-url>` to stage the submodule pin. Register it explicitly in [modules/index.mjs](./modules/index.mjs); do not copy its implementation into the parent repository.
- Use `app/Models/` for SQLite reads and writes, `app/Services/` for shared application logic, and `resources/` for views, styles, and browser scripts. Only change `packages/wire-node/` for behavior that should apply to all runtime consumers.
- Register schema changes in [database/migrations/index.mjs](./database/migrations/index.mjs). Migrations run on database open, so they must be safe to repeat and preserve existing data. Test a fresh database and an upgrade when a schema change affects saved settings.

## Trust boundaries

Component state and props are signed, not secret. Declare writable paths in `static models` and callable methods in `static actions`. Recheck access on the server before changing records; hiding a link is not authorization. Use `html` for interpolated text and quoted attributes; never pass user input directly to `raw()`.

Use a temporary database or `createStarterApp()`'s in-memory default for tests. Do not run setup, account grants, or destructive fixtures against a developer's workspace. Keep SQLite files and sidecars, signing and join keys, `.env` files, and private installation settings out of commits and test output.

## Verify the change

Use Node.js 22.13 or later and `npm ci` in a clean checkout. Run the smallest test that exercises the change first, then the relevant suite:

| Command                | Coverage                                                     |
|------------------------|--------------------------------------------------------------|
| `npm test`             | Unit tests and HTTP feature tests.                           |
| `npm run test:browser` | Chromium tests for real interaction, layout, and navigation. |
| `npm run test:all`     | Both suites.                                                 |

For a bug fix, make a regression test fail before changing the implementation. For a package or CLI change, install an `npm pack` tarball in a separate project: a working import inside this checkout does not prove the shipped package works. Update the README when setup or app behavior changes, and the feature reference when runtime behavior changes.
