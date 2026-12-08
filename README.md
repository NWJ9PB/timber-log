# Baseplate

Baseplate is a Node.js application boilerplate. Use it to start an app with sign-in, email verification, a SQLite database, and an admin console already in place. Give the workspace your own name and branding, then add the features your app needs as modules.

Baseplate uses **Wire Node** (`@wire-node/core`) to render interactive components on the server. There is no frontend build step. The runtime is inspired by Laravel Livewire, but does not use PHP, Blade, or Livewire's wire protocol.

[Run Baseplate](#run-baseplate) · [Make it your own](#make-it-your-own) · [Write a component](#write-a-component) · [Deployment](#deployment) · [Agent guide](./AGENTS.md)

## Run Baseplate

You need **Node.js 22.13 or later**, npm, and read access to all three private [module repositories](#module-repositories). From the root of a fresh Git checkout:

```sh
git submodule update --init --recursive
npm ci
npm run setup -- --mode single
npm start
```

Open <http://127.0.0.1:3000>, choose **Create an account**, and register. On the verification screen, choose **Open local email inbox**, open the verification message, and confirm your address. The development inbox belongs to that browser; no SMTP account or demo credentials are needed.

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
- **Add your own features.** Use the [workspace submodule](./modules/workspace) as a working example of pages, access rules, and navigation. Keep feature code alongside its manifest, register the module in [modules/index.mjs](./modules/index.mjs), and restart to load the new code. The console manages installed modules; it does not install code.

### Workspace branding

Under **Administration → Branding**, you can set the workspace icon, sign-in banner, and sidebar banner. Upload a PNG, JPEG, or WebP up to 4 MiB. The icon also supplies the favicon. These images are public, so use artwork intended for visitors.

The accent picker works on **every** colorway, including Default, OLED Black, the Material 3 presets, Yotsuba, and Yotsuba Blue. Changing the accent keeps the preset's surfaces and each member's appearance preference. On a preset, **Use original accent → Save accent** restores its accent.

To make a custom OLED colorway:

1. Under **Create a colorway**, enter a name and choose an accent.
2. Open **Surface colors → Use OLED dark colors**. This sets the dark canvas and sidebar to `#000000` without changing light mode or your accent. Set **Dark mode → Panels** to `#000000` too if you want black cards. Both modes also have separate text, muted text, and border controls.
3. Choose **Add colorway** to save it to the list. Choose **Apply** when you want the workspace to use it.

## Module repositories

Baseplate pins three independently maintained repositories. The parent owns [the registry](./modules/index.mjs), the application shell, routing and access checks, shared account services, and database initialization.

| Checkout | Private upstream | Owns |
| --- | --- | --- |
| `modules/authentication` | [baseplate-module-authentication](https://github.com/NWJ9PB/baseplate-module-authentication) | Sign-in, registration, verification and recovery handlers, guest screens, and account mail. |
| `modules/workspace` | [baseplate-module-workspace](https://github.com/NWJ9PB/baseplate-module-workspace) | Dashboard, profile, appearance, and account-management forms. |
| `modules/administration` | [baseplate-module-administration](https://github.com/NWJ9PB/baseplate-module-administration) | Admin pages, admin data access, branding assets and migrations, and the admin stylesheet. |

Use `git clone --recurse-submodules` for a new checkout. After pulling Baseplate or switching branches, `git submodule update --init --recursive` restores the pinned commits; it does not follow module branch tips. GitHub source ZIPs do not include submodules.

To change a module, branch inside it: `git -C modules/workspace switch -c fix/profile`, for example. Test in the full Baseplate checkout, then commit, push, and merge in the module repository. Check out the published commit you want inside `modules/workspace`, run `git add modules/workspace` in Baseplate, and commit that pointer separately. Inspect pins with `git submodule status --recursive` and staged updates with `git diff --cached --submodule=log`.

The submodule URLs are relative to the parent remote: keep the repositories as siblings, or set explicit module URLs when forking to another owner. An npm tarball from an initialized checkout includes implementation files; distribute it only to people authorized to receive that source.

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

Keep the database (including its SQLite sidecar files), signing keys, SMTP credentials, and private worker configuration out of version control. Back up the database before an upgrade. If an older installation still uses `data/starter.sqlite`, stop its processes, unset `WIRE_DATABASE`, and run `npm run console -- data:relocate` to copy it to the current location without deleting the originals.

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

The generated test uses `testComponent` from `@wire-node/core/testing` to call the component over HTTP. Keep focused feature tests in the owning module's `tests/Unit/`; `npm test` runs those along with the parent's [unit](./tests/Unit/) and [HTTP integration tests](./tests/Feature/). Use [`tests/Browser/`](./tests/Browser/) when the regression depends on real clicks, navigation, or DOM updates.

## License

No project license is specified in this repository.
