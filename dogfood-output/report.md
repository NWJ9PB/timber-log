# Baseplate QA

**Target:** The application boilerplate now named Baseplate, tested on `http://127.0.0.1:3000`.

**Scope:** Public landing page, authenticated dashboard, account lifecycle, Livewire settings, and installed npm artifact.

| Check | Verified result |
| --- | --- |
| `npm run test:all` | 45 Node tests and 6 Chromium tests passed. |
| Native browser registration | Registered with synthetic credentials, confirmed a browser-local email link, and reached the authenticated dashboard. |
| Settings and sign-in | Chromium saved the display name, navigated without reloading, persisted dark mode, logged out, and signed in again; no console errors or horizontal overflow at 390 CSS px. |
| Account lifecycle | HTTP and SQLite tests covered wrong credentials, CSRF, throttling, recovery, verified email changes, password rotation, revocable sessions, and password-confirmed deletion. |
| Live process | `/` returned 200, unauthenticated `/dashboard` returned 303 to `/login`, `/starter.css` returned 200, and `/transfers` returned 404. |
| Packaged artifact | Installed into a clean directory; landing page and stylesheet returned 200. Archive excluded account data and signing keys. |

The real-browser test caught a null Origin header on native form POSTs under `no-referrer`; `strict-origin` preserves the same-origin check while omitting token-bearing URL paths. The local inbox also now omits consumed or invalidated links. Both regressions passed after their fixes.

External SMTP delivery, other browser engines, and production traffic were not exercised. Production startup requirements and disabled development-inbox behavior were covered in the HTTP suite.

## Administration console (0.2.0)

`npm run test:all` passed 55 Node tests and 7 Chromium tests. In an isolated browser and SQLite fixture, the administrator invited a user, verified the invitation through activation, edited the record, changed its role, suspended it, archived it, restored it, and reactivated it. The same run revoked a session, checked the activity log, disabled public registration, ran the SQLite integrity check, and verified the users page at 390 CSS px without horizontal page overflow or console errors. Separate Node tests denied non-administrators at every admin route, handled revoked signed snapshots, and verified only expired credentials were pruned.

An online copy of the live SQLite database was migrated twice. Existing account credentials, roles, sessions, and pending links were unchanged and the integrity check returned `ok`. After restarting, the live server enforced sign-in on the new admin routes, served the admin stylesheet, and retained `user0001@a.a` as an active verified administrator. The installed npm artifact served the admin assets and excluded the database and signing material. Local invitation delivery was exercised; external SMTP was not.

## Laravel-style directory layout and account menu (0.3.0)

`npm run test:all` passed 58 Node tests and 9 Chromium tests. At 1920×1080 the signed-in main region reached the viewport boundaries beside the sidebar. At 390×844 it had no horizontal page overflow. The username menu disclosed profile, password/session, appearance and logout actions; Chromium exercised pointer and keyboard opening, Escape and outside-click dismissal, profile navigation, and logout.

The production-shaped npm artifact loaded the reorganized entry points and assets without exposing server source or private storage. SQLite backup and signing-key comparison passed before switching runtime paths. The old data was retained in `storage/app/private/legacy-data/` for rollback; the running app uses `database/database.sqlite` and the existing signing key under `storage/framework/`.

## Server status, shard pool and installer (0.4.0)

`npm run test:all` passed 65 Node tests and 9 Chromium tests. Chromium observed CPU, memory, and disk meters on the authenticated Admin Overview and confirmed the timestamp advanced through automatic refresh. An isolated real two-worker pool served requests through both worker PIDs, accepted an authenticated signed update on a different worker, shared the verification inbox, and replaced a stopped worker without invalidating the administrator session. Independent SQLite connections also exercised rate limits, encrypted preview mail, component settings, and single-use downloads.

The installed npm artifact's setup command provisioned a disposable database in shard mode. A separate CLI test provisioned the first administrator and verified that switching back to single mode kept the signing key and session. The live SQLite migration was rehearsed on a backup. The guided installer then saved two-worker mode for the existing app. After restart both workers reported online at port 3000, guest admin requests redirected to login, and SQLite integrity and existing verified admin access were preserved. This was tested on one Windows host, not across multiple hosts.

## Application usage (0.4.1)

67 Node tests and 9 Chromium tests passed. A real HTTP test preserved a POST body while measuring socket traffic, a server error, and an interrupted response. The usage rollup retained the last reported totals of a replaced worker and expired entries from its one-minute window. Chromium verified the protected usage chart and request counters, and the live restart restored both shard workers without changing existing administrator access.

## Modules and sidebar navigation (0.5.0)

71 Node tests and 9 Chromium tests passed. Chromium exercised the separate Workspace and Administration sidebar sections and disabled/re-enabled System through the module manager, observing its link disappear and return. HTTP tests proved the same persisted switch worked across two shards, blocked direct routes and previously signed component updates, and left data and audit history intact. A fixture installed a workspace module with both a component page and a native route. Required-module and dependency checks rejected incompatible changes. After the additive migration and restart, the live module manager still required administrator access and both shards were online.

## After-login maintenance (0.5.1)

72 Node tests and 9 Chromium tests passed. HTTP login tests proved that a member received a session and then a maintenance notice, while an administrator signed in and accessed both the dashboard and maintenance controls. Existing signed component updates and protected transfers were blocked during the pause. The browser and real two-shard fixture exercised enabling and disabling the gate; reopening restored existing member sessions. The live server restarted with both shards online, maintenance off, and SQLite integrity and administrator access verified.

## Optional main and linked workers (0.6.0)

74 Node tests and 9 Chromium tests passed. The installer defaulted to standalone without creating a join key. It rejected wrong credentials, a different SQLite file, and a non-loopback main URL. Two independent worker processes joined the main instance, served authenticated requests and accepted a signed update generated by the main. Worker setup left the main configuration unchanged. Stopping workers retained service on the remaining worker and then on the main itself. The current deployment restarted in standalone mode; login worked, the shard control endpoint was absent, and existing administrator access and SQLite integrity were verified.

## Workspace branding (0.6.1)

75 Node tests and 9 Chromium tests passed. A saved workspace name containing HTML metacharacters and a title separator rendered correctly on public and authentication pages and in the outgoing account email. Chromium verified the sidebar and browser title immediately after a rename and again after navigation. The deployed site’s landing, login, registration, reset-request pages, and startup message were checked against the unchanged saved workspace name.

## Icons, banners, and colorways

82 Node tests and 13 Chromium tests passed (browser runner capped at two concurrent files). Chromium exercised file selection and clearing, real icon and favicon generation, guest authentication banners, the sidebar layout switch and fallback, and named colorways with System, Light, and Dark appearance. HTTP tests verified shared branding across SQLite connections, including pages loading their advertised assets and palette after another instance edits or removes them. The local server restarted on port 3000. Live public pages, the default palette and favicon, and the guest sign-in redirect were checked. SQLite passed its integrity and foreign-key checks, and all preexisting rows matched the pre-restart backup. Test branding was not applied to the live workspace.

## Built-in colorway presets

85 Node tests and 14 Chromium tests passed (browser runner capped at two concurrent files). Chromium checked OLED Black on the actual canvas and sidebar, switching to explicit Light without changing the workspace preset, applying Material 3 Lavender and Yotsuba, and rendering the Yotsuba panel on the guest login page. HTTP tests covered existing name collisions, built-in protection, and loading a previous palette revision after another instance switches presets. The local server started on port 3000; all six presets were present, the active choice did not change, and all preexisting rows matched the migration backup.

## Editable accents and custom OLED colorways

88 unit/feature tests and 16 Chromium tests passed (two concurrent browser test files). Chromium changed and restored the OLED preset accent without changing its black sidebar, built a custom OLED palette by hand on a mobile viewport, and verified the rendered canvas, panels, and sidebar after reload. The OLED shortcut preserved the draft's name, accent, and light colors, including after a contrast error. HTTP tests retrieved the original custom stylesheet after the colorway was edited and deleted. On an isolated copy of the existing workspace, the migration preserved every previous colorway, branding setting, published revision, and image byte; SQLite integrity and foreign-key checks passed.
