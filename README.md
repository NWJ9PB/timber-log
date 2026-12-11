# Baseplate

Baseplate is a Node.js application boilerplate. Use it to start an app with sign-in, email verification, a SQLite database, and an admin console already in place. Give the workspace your own name and branding, then add the features your app needs as modules.

Baseplate uses **Wire Node** (`@wire-node/core`) to render interactive components on the server. There is no frontend build step. The runtime is inspired by Laravel Livewire, but does not use PHP, Blade, or Livewire's wire protocol.

[Run Baseplate](#run-baseplate) · [Make it your own](#make-it-your-own) · [Write a component](#write-a-component) · [Deployment](#deployment) · [Agent guide](./AGENTS.md)

## Run Baseplate

You need **Node.js 22.13 or later**, npm, Git on `PATH`, and read access to the [module repositories](#module-repositories). From the root of a fresh Git checkout:

```sh
npm ci
npm run setup -- --mode single
npm start
```

`npm ci` initializes missing submodules at their pinned commits, including nested submodules. If lifecycle scripts are disabled or Git authentication needs attention, run `npm run modules:init` explicitly. Setup, start, console commands, and tests check for missing modules before they run.

Open <http://127.0.0.1:3000>, choose **Create an account**, and register. On the verification screen, choose **Open local email inbox**, open the verification message, and confirm your address. The development inbox belongs to that browser; no SMTP account or demo credentials are needed.

### Passkeys

Sign in with your password and verify your email, then go to **Settings → Passkeys**. Confirm your password and add a passkey using your device, password manager, or security key. The next time you log in, select **Sign in with a passkey**. Password sign-in still works.

Use <http://localhost:3000/login> for local passkeys, not the IP address. For a deployment, use a named HTTPS host and set `PUBLIC_ORIGIN` to its exact origin. Passkeys are tied to the host they were enrolled on. Password recovery removes saved passkeys; sign in with the new password to enroll again.

Setup creates `database/database.sqlite` and a local signing key in `storage/framework/`. Baseplate runs migrations on startup and keeps accounts across restarts. Use `PORT` for a different listening port or `WIRE_DATABASE` for a different database file.

### Get administrator access

Registration creates a member, not an administrator. From a second terminal in the same checkout, promote the account you just created. Replace the example with its exact lowercase email:

```sh
npm run console -- admin:grant member@example.test
```

Open `/admin` while signed in with that verified account. For unattended installation, `npm run setup -- --help` lists the first-admin options, including `--password-stdin`. Supply the password through standard input, not a command argument.

## Make it your own

Start a new project from a recursive Git clone or fork of this repository, without copying a running workspace's database or private storage. Each fresh installation starts as **Baseplate**; upgrading an existing installation keeps its saved name.

- **Name your app.** In **Administration → Workspace**, change **Workspace name**. Pages, account emails, and startup messages use the saved name. If your fork should start every new database with a different name, change the [workspace default](./config/workspace.mjs), not the runtime package name.
- **Choose what to keep.** Members have profile, password, session, and appearance settings. Administrators can invite users, manage roles, review activity, check server usage, and pause member access under **Maintenance**. Turn optional features off under **Modules** without deleting their data.
- **Publish public updates.** Use **Administration → Public Site** to publish blog posts and announcements that visitors can read without an account. See the [Public Site guide](./modules/public-site/README.md).
- **Connect an integration.** The read-only JSON API starts at `/api/v1`. Create scoped, expiring bearer tokens under **Settings → API tokens** for private account or order reads. See the [API guide](./modules/api/README.md) and `/api/v1/openapi.json`.
- **Run an event.** Open **Event tickets → Manage events** to publish events with venue capacity and numbered or general-admission tickets. Set a UTC end time to show the event under **Now showing** on the public homepage. See the [Event Ticketing guide](./modules/event-ticketing/README.md) for Stripe, Google Wallet, gate staff, phone scanning, and a separate live display.
- **Run building access.** In **Workspace → Gate Turnstile**, assigned staff issue visitor, worker, and corporate QR passes and run scanners at entrances and internal access points. See the [Gate Turnstile guide](./modules/gate-turnstile/README.md) to set up points, connect an IoT controller, and use an external directory.
- **Add your own features.** Use the [workspace submodule](./modules/workspace) as a working example of pages, access rules, and navigation. Add a [separate module repository](#add-a-module), register it in [modules/index.mjs](./modules/index.mjs), and restart to load the new code. The console manages installed modules; it does not install code.

### Workspace branding

Under **Administration → Branding**, you can set the workspace icon, sign-in banner, and sidebar banner. Upload a PNG, JPEG, or WebP up to 4 MiB. The icon also supplies the favicon. These images are public, so use artwork intended for visitors.

The accent picker works on **every** colorway, including Default, OLED Black, the Material 3 presets, Yotsuba, and Yotsuba Blue. Changing the accent keeps the preset's surfaces and each member's appearance preference. On a preset, **Use original accent → Save accent** restores its accent.

To make a custom OLED colorway:

1. Under **Create a colorway**, enter a name and choose an accent.
2. Open **Surface colors → Use OLED dark colors**. This sets the dark canvas and sidebar to `#000000` without changing light mode or your accent. Set **Dark mode → Panels** to `#000000` too if you want black cards. Both modes also have separate text, muted text, and border controls.
3. Choose **Add colorway** to save it to the list. Choose **Apply** when you want the workspace to use it.

## Module repositories

Baseplate installs independently maintained module repositories through [one explicit catalog](./modules/index.mjs). Each package owns its features, routes, migrations, and runtime contributions. **Administration → Modules** groups features by package and shows required and optional dependencies. See the [module contract](./MODULES.md) for the manifest and lifecycle rules.

| Checkout | Upstream | Owns |
| --- | --- | --- |
| `modules/authentication` | [authentication](https://github.com/nwj9pb/authentication) | Sign-in, registration, verification and recovery handlers, account screens, and account mail. |
| `modules/workspace` | [workspace](https://github.com/nwj9pb/workspace) | Dashboard, profile, appearance, and account-management forms. |
| `modules/administration` | [administration](https://github.com/nwj9pb/administration) | Admin pages, admin data access, branding assets and migrations, and the admin stylesheet. |
| `modules/api` | [api](https://github.com/nwj9pb/api) | Read-only API, scoped tokens, and OpenAPI documentation. |
| `modules/public-site` | [public-site](https://github.com/nwj9pb/public-site) | Public homepage, blog, and announcements. |
| `modules/event-ticketing` | [event-ticketing](https://github.com/nwj9pb/event-ticketing) | Event publishing, ticket sales, orders, and gate operations. |
| `modules/gate-turnstile` | [gate-turnstile](https://github.com/nwj9pb/gate-turnstile) | Access points, QR passes, staff authorization, and scans. |

In a development checkout, `npm run modules:check` accepts local module repositories. For a release, publish and pin every installed package; `npm pack` rejects unpinned or dirty module worktrees.

`git clone --recurse-submodules` works too. After pulling or switching branches, save any module edits before running `git submodule update --init --recursive` to restore the new pins. If repository URLs changed, first run `git submodule sync --recursive`. `npm run modules:init` only fills missing checkouts; if another module is on a different commit, it stops rather than moving that checkout. GitHub source ZIPs do not include submodules.

### Add a module

1. Create a separate repository and push its initial commit, including a [`module.mjs` default manifest](./MODULES.md#package-contract). Give everyone who installs the parent, including CI, read access to that repository.
2. In Baseplate run `npm run modules:add -- reporting ../reporting.git` for a sibling repository, or pass its HTTPS or SSH URL. This stages `.gitmodules` and a commit pointer at `modules/reporting`; it does not push anything.
3. Add the package ID to [`modules/installed.json`](./modules/installed.json), the explicit input to [`modules/index.mjs`](./modules/index.mjs), then run `npm run modules:check` and `npm test`. There is no separate registration for its routes, migrations, or services. Commit the parent changes only after the pinned module commit is available from its remote. No per-module npm scripts are needed.

To change a module, branch inside it: `git -C modules/workspace switch -c fix/profile`, for example. Test in the full Baseplate checkout, then commit, push, and merge in the module repository. Check out the published commit you want inside `modules/workspace`, run `git add modules/workspace` in Baseplate, and commit that pointer separately. Inspect pins with `git submodule status --recursive` and staged updates with `git diff --cached --submodule=log`.

`npm pack` requires initialized, clean module checkouts at the recorded pins. The tarball includes module implementation files but no Git metadata; distribute it only to people authorized to receive that source. Installing the tarball does not fetch submodules.

## Write a component

To try the Wire Node runtime on its own, save this as `counter.mjs` beside `package.json` after running `npm ci`. The `@wire-node/core` import resolves to the runtime in this checkout. Baseplate pages use the same components, registered through application modules.

```js
import { createServer } from 'node:http';
import { Component, createLivewire, html } from '@wire-node/core';

class Counter extends Component {
  static actions = ['increment'];
  state = { count: 0 };

  increment() { this.state.count += 1; }

  render() {
    return html`<main>
      <button type="button" wire:click="increment">Add one</button>
      <output>${this.state.count}</output>
    </main>`;
  }
}

const app = createLivewire({ cookieName: 'counter_session' })
  .component('counter', Counter)
  .page('/', 'counter', { title: 'Counter' });

createServer(app.handler()).listen(3001, '127.0.0.1');
```

Run `node counter.mjs`, open <http://127.0.0.1:3001>, and click **Add one**. The server increments the count; refreshing starts a new counter. `static actions` exposes the method, not the field. For form inputs, declare writable fields in `static models` and bind them with `wire:model`.

The [feature and directive reference](./FEATURES.md) covers validation, nested components, partial rendering, uploads, streaming, navigation, and differences from Livewire. If you only want the component runtime in another Node.js project, run `npm pack` here and install the resulting `.tgz` there. To start a new app with the workspace and admin console, use the boilerplate checkout instead.

## Deployment

Baseplate listens on loopback. For a public deployment, put an HTTPS reverse proxy in front of it and provide the following environment variables to the process:

| Variable        | Value                                                                                  |
|-----------------|----------------------------------------------------------------------------------------|
| `NODE_ENV`      | `production`. This disables the browser-local email inbox.                             |
| `PUBLIC_ORIGIN` | The exact public HTTPS origin, without a path, query string, or credentials.           |
| `WIRE_SECRET`   | A random signing secret of at least 32 bytes, kept stable across workers and restarts. |
| `SMTP_URL`      | The mail server URL: `smtps:` for implicit TLS or `smtp:` with STARTTLS required.      |
| `MAIL_FROM`     | The sender address for verification, recovery, and invitation emails.                  |

To expose the API and API token settings, configure [authenticated HTTPS forwarding](./modules/api/README.md#reverse-proxy) with `WIRE_API_PROXY_SECRET`. Set the same value on the main instance and any workers.

Keep the database (including its SQLite sidecar files), signing keys, proxy secrets, SMTP credentials, and private worker configuration out of version control. Back up the database before an upgrade. If an older installation still uses `data/starter.sqlite`, stop its processes, unset `WIRE_DATABASE`, and run `npm run console -- data:relocate` to copy it to the current location without deleting the originals.

**Component snapshots are signed, not encrypted.** State and props are visible to the browser. Keep credentials out of both, and check permissions on the server before changing a record. The standalone component example uses a temporary key and is for local development.

<details>
<summary>Optional: run multiple processes on one machine</summary>

For a supervised pool of two workers, stop the running app and run:

```sh
npm run setup -- --mode shard --shards 2
npm start
```

The pool supports 2–8 workers and replaces failed children. To manage workers separately, stop the previous deployment and start the main instance in one terminal:

```sh
npm run setup -- --mode main
npm start
```

In a second terminal in the same checkout, register a worker with the running main instance and start it:

```sh
npm run setup -- --mode worker --main-url http://127.0.0.1:3000 --worker-id shard-east
npm start -- --worker shard-east
```

Use the main instance's actual port if you changed `PORT`. Workers share the same local SQLite database, signing key, release, and runtime settings. This does not partition the database or support workers on other machines. The main instance can serve requests when no worker is available; manually started workers need their own supervisor. To return to one process, stop the main and workers and repeat the single-process quick start without reinstalling dependencies.

</details>

## Repository layout

| Path                                                                                    | What to find there                                                                      |
|-----------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------|
| [`packages/wire-node/`](./packages/wire-node/)                                          | Component runtime, browser client, testing API, and scaffolding CLI.                    |
| [`app/`](./app/) and [`resources/`](./resources/)                                       | Shared account storage and services, request security, form helpers, and the page shell. |
| [`modules/`](./modules/) and [`routes/`](./routes/)                                     | Pinned feature implementations, trusted module registration, and web and console routing. |
| [`public/index.mjs`](./public/index.mjs) and [`bootstrap/app.mjs`](./bootstrap/app.mjs) | HTTP entry point and Baseplate application wiring.                                      |
| [`config/`](./config/) and [`database/migrations/`](./database/migrations/)             | Runtime settings, data paths, and schema migrations.                                    |

## Tests

Run `npm test` for unit and HTTP feature tests. `npm run test:browser` runs the Chromium suite; `npm run test:all` runs both. Browser tests use `playwright-core`. If a supported browser is not already available, run `npx playwright-core install chromium` or set `BROWSER_PATH` to a Chrome, Chromium, or Edge executable.

To generate a component, a separate view, and a runnable test from the repository root:

```sh
node packages/wire-node/bin/wire-node.mjs make examples.counter --split --test
node --test components/examples/counter.test.mjs
```

The generated test uses `testComponent` from `@wire-node/core/testing` to call the component over HTTP. `npm test` runs both parent and module `tests/Unit/*.test.mjs` and `tests/Feature/*.test.mjs`. `npm run test:browser` picks up `tests/Browser/*.test.mjs` in both places for real clicks, navigation, and DOM updates.

## License

No project license is specified in this repository.
