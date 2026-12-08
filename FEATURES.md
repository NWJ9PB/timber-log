# Baseplate's component runtime: Livewire 4.x compatibility

Baseplate is an application boilerplate built on **Wire Node** (`@wire-node/core`). This reference describes the runtime. Like Laravel Livewire, it uses server-side components and HTML directives to build reactive interfaces.[1][2] It has its own signed protocol; PHP components, Blade templates, and Livewire clients are not interchangeable with it.

| Livewire feature area | Node implementation | Difference or limit |
| --- | --- | --- |
| Installation, quickstart, component formats, namespaces [1][2][3] | npm package; class, object and split-view components; dotted names; `wire-node make` with `--class`, `--split`, `--test` | No Composer, Artisan, Blade compiler, emoji filenames, template conversion, or PHP upgrades. |
| Pages, layouts, title | `app.page`, `static layout`, `static title`, async props from route context, default assets | Exact named parameters, not Laravel route binding or route groups. |
| Properties, forms, validation, locked properties | `state`, typed writable model paths, locks, Form helper, wildcard/async validation, error bag, live validation and reset | Built-in Node rules plus custom functions; Laravel rules and Eloquent/DB rules do not port automatically. |
| Actions, async, renderless, JSON [7][11] | Action allowlist, per-action authorization, arguments/returns, special `$set`, `$toggle`, `$refresh`, detached and JSON actions | Parallel calls must be opted in server-side; no state merge for detached calls. |
| Events, listeners | Custom browser events; component listeners; global, self and named dispatch | Listener names are explicit; no Laravel Echo/broadcasting adapter or wildcard listeners. |
| Lifecycle, hydration, synthesizers | Signed hydration/dehydration; boot/mount/update/render hooks; Date, Map, Set, BigInt and registered codecs | Node state format and hook signatures. No PHP type deserialization. |
| Nesting, reactive/modelable props | Keyed preserved children, opt-in reactive props and modelable two-way binding | Parent and child commits serialize; signed child tokens accompany parent commits. |
| Islands, placeholder, lazy/defer, isolate [4] | Named partial renderers, lazy/deferred roots and islands, placeholders, separate requests | Explicit render methods instead of Blade blocks. Islands share state and don't update sibling HTML on their own. |
| Computed, URL, session, pagination | Per-request computed cache, query aliases/history, pluggable session store, array pagination | No shared computed cache; use application-level caching/DB pagination when needed. |
| Uploads, downloads, redirects | Session/component/model-bound temporary files, multiple files, progress/cancel, raster previews, one-shot downloads, same-origin redirects | Buffered within fixed limits; no bundled S3/direct-upload adapter; reauthorize sensitive permanent files separately. |
| Navigation, current, persist, teleport | Same-origin SPA navigation with hover prefetch, back/forward, persisted client DOM, active links, template portals | No JavaScript re-evaluation on page swap; use external modules and navigation hooks. Persisted nodes must not contain server components. |
| JavaScript, Alpine, CSP, JS actions [5] | Alpine CSP build, `$wire`, client methods, hooks and custom directives | No `eval`/arbitrary action expressions. Alpine CSP expression restrictions still apply. |
| Scoped/global styles [14] | External style/module assets, native `@scope` CSS text | No Blade `<style>` extraction. Requires native browser `@scope` support for inline scoped CSS. |
| Security, release tokens [13] | HMAC snapshots bound to current session, principal and release, expiry, CSRF, route reauthorization, body/file limits | Session auth, rate limiting, domain idempotency, and durable storage remain app responsibilities. |
| Testing, packages, troubleshooting | Real HTTP testing API, Node and Chromium test suites, CLI, plug-in registration and browser hooks | No Laravel/Pest integration, packaging commands, or drop-in upstream package support. |

## Browser directives

| Directive | Supported behavior |
| --- | --- |
| `wire:click`, `wire:submit`, native/custom events | JSON arguments, classic single-quoted strings; `.prevent`, `.stop`, `.self`, `.once`, `.outside`, `.window`, `.document`, keyboard modifiers, `.debounce`, `.throttle`, `.renderless`, `.async`, `.preserve-scroll`. Submit prevents a full reload. |
| `wire:model` [10] | Deferred/live model sync with blur/change/enter/lazy timing; typed modifiers, debounce/throttle, `.fill`, `.deep`, `.renderless`, `.preserve-scroll`; text, select, radio, checkbox, checkbox arrays, files, and contenteditable. |
| `wire:loading`, `wire:dirty`, `wire:offline`, `wire:cloak` | Pending/dirty/offline visibility; target filters, class/attribute toggles, delay presets, trigger `data-loading`; initial cloaking. |
| `wire:bind`, `wire:text`, `wire:show` [6] | Property paths and negation; safe attribute subset, text updates, conditional visibility. Free-form JS and JS object expressions belong in app JavaScript/Alpine. |
| `wire:init`, `wire:poll`, `wire:intersect` [9] | Initial action, intervals/visibility, enter/leave, thresholds, margins, parent/once, action modifier handling. |
| `wire:ignore`, `wire:key`, `wire:ref`, `wire:replace` | `morphdom` patching, ignored/`.self` regions, keyed elements, `$wire.$refs`, replace children/element. |
| `wire:confirm` | Confirmation and typed `.prompt`. |
| `wire:transition` [12] | Enter/leave fades; named action transitions via native View Transitions where available; reduced-motion fallback. |
| `wire:sort` | Native drag/drop, item IDs and positions, handle/ignore and grouping; app validates and persists order. No touch-only drag engine. |
| `wire:stream` [8] | Early NDJSON HTML chunks; append or replace. |
| `wire:navigate`, `wire:current`, `wire:persist`, `wire:teleport` | Declarative browser routing, stateful client DOM, and portals. |
| `wire:island`, lazy metadata | Scope an action to a registered region; automatic placeholder activation. |

The test suite exercises representative paths rather than every modifier combination. See the [Baseplate deployment guide](./README.md#deployment) for configuration and storage boundaries.

## Sources

[1] https://livewire.laravel.com/docs/4.x/quickstart
[2] https://livewire.laravel.com/docs/4.x/components
[3] https://livewire.laravel.com/docs/4.x/upgrading
[4] https://livewire.laravel.com/docs/4.x/islands
[5] https://livewire.laravel.com/docs/4.x/alpine
[6] https://livewire.laravel.com/docs/4.x/wire-bind
[7] https://livewire.laravel.com/docs/4.x/attribute-async
[8] https://livewire.laravel.com/docs/4.x/wire-stream
[9] https://livewire.laravel.com/docs/4.x/wire-intersect
[10] https://livewire.laravel.com/docs/4.x/wire-model
[11] https://livewire.laravel.com/docs/4.x/attribute-json
[12] https://livewire.laravel.com/docs/4.x/attribute-transition
[13] https://livewire.laravel.com/docs/4.x/release-tokens
[14] https://livewire.laravel.com/docs/4.x/styles
