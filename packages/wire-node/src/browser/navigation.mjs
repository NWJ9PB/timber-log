import { directive, findDirective } from './state.mjs';

const assetSelector = 'link[rel="stylesheet"][data-wire-asset],script[type="module"][src][data-wire-asset]';
const sameOrigin = value => typeof value === 'string' && URL.canParse(value, location.href) &&
  new URL(value, location.href).origin === location.origin;

export function highlight() {
  for (const link of document.querySelectorAll('a[href]')) {
    const attr = findDirective(link, 'current');
    if (!attr || !sameOrigin(link.href)) continue;
    const url = new URL(link.href);
    const mods = directive(attr.name).mods;
    const trim = path => mods.includes('strict') || path === '/' ? path : path.replace(/\/$/, '');
    const path = trim(url.pathname), current = trim(location.pathname);
    const on = path === current || (!mods.includes('exact') && path !== '/' && current.startsWith(path + '/'));
    for (const name of attr.value.split(/\s+/).filter(Boolean)) link.classList.toggle(name, on);
    if (on) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
}

export function queryEffects(entries) {
  if (!entries?.length) return;
  const url = new URL(location.href);
  let push = false;
  for (const { key, value, push: history } of entries) {
    if (value == null) url.searchParams.delete(key); else url.searchParams.set(key, value);
    push ||= history;
  }
  if (url.href !== location.href) window.history[push ? 'pushState' : 'replaceState']({ ...window.history.state, wire: true }, '', url);
  highlight();
}

export function makeNavigation({ swap }) {
  let active;
  let sequence = 0;
  const prefetch = new Map();
  const announce = (name, detail, cancelable = false) => document.dispatchEvent(new CustomEvent(`wire:${name}`, { detail, cancelable, bubbles: true }));
  const key = url => url.origin + url.pathname + url.search;
  const fetchPage = (url, signal) => fetch(url, { signal, credentials: 'same-origin', headers: { 'X-Wire-Navigate': '1', Accept: 'text/html' } });
  const recordScroll = () => history.replaceState({ ...history.state, wire: true, scroll: [scrollX, scrollY] }, '', location.href);
  const signature = doc => [...doc.querySelectorAll('[data-wire-track="reload"]')].map(el => el.getAttribute('href') ?? el.getAttribute('src')).join('\n');

  async function navigate(path, { replace = false, pop = false, transition = false, restore } = {}) {
    if (!sameOrigin(path)) throw new TypeError('Navigation requires a same-origin URL');
    const url = new URL(path, location.href);
    if (!announce('navigate', { url, history: pop }, true)) return false;
    const generation = ++sequence;
    active?.abort();
    const abort = new AbortController();
    active = abort;
    try {
      if (!pop) recordScroll();
      const cached = prefetch.get(key(url));
      prefetch.delete(key(url));
      let response = cached && cached.expires > Date.now() ? await cached.promise : null;
      if (!response) response = await fetchPage(url, abort.signal);
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html') || !sameOrigin(response.url)) throw new Error('Page requires a full load');
      const next = new DOMParser().parseFromString(await response.text(), 'text/html');
      if (generation !== sequence) return false;
      if (!next.querySelector('[wire\\:id]') || signature(document) !== signature(next)) throw new Error('Page requires a full load');
      const destination = new URL(response.url);
      destination.hash = url.hash;
      announce('navigating', { url: destination });
      const apply = () => {
        if (generation !== sequence) return;
        if (!pop) history[replace ? 'replaceState' : 'pushState']({ wire: true, scroll: [0, 0] }, '', destination);
        document.title = next.title;
        document.documentElement.lang = next.documentElement.lang;
        document.documentElement.dir = next.documentElement.dir;
        for (const asset of next.head.querySelectorAll(assetSelector)) {
          const name = asset.hasAttribute('src') ? 'src' : 'href';
          const address = new URL(asset.getAttribute(name), destination).href;
          if (!sameOrigin(address) || [...document.head.querySelectorAll(assetSelector)].some(el => el[name] === address)) continue;
          const added = document.createElement(asset.localName);
          for (const { name, value } of asset.attributes) added.setAttribute(name, value);
          added[name] = address;
          document.head.append(added);
        }
        swap(next.body);
        highlight();
        if (restore) scrollTo(...restore);
        else if (destination.hash) {
          let hash; try { hash = decodeURIComponent(destination.hash.slice(1)); } catch { hash = destination.hash.slice(1); }
          document.getElementById(hash)?.scrollIntoView();
        } else scrollTo(0, 0);
        announce('navigated', { url: destination });
      };
      if (transition && document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) await document.startViewTransition(apply).updateCallbackDone;
      else apply();
      return true;
    } catch (error) {
      if (generation !== sequence || error.name === 'AbortError') return false;
      if (replace || pop) location.replace(url); else location.assign(url);
      return false;
    }
  }

  function linkFor(event) {
    const anchor = event.target?.closest?.('a[href]');
    const wire = anchor && findDirective(anchor, 'navigate');
    if (!wire || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self') || !sameOrigin(anchor.href)) return null;
    const url = new URL(anchor.href);
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return null;
    return { url, mods: directive(wire.name).mods };
  }
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const link = linkFor(event);
    if (!link) return;
    event.preventDefault();
    void navigate(link.url.href, { transition: link.mods.includes('transition') });
  });
  document.addEventListener('pointerover', event => {
    const link = linkFor(event);
    if (!link?.mods.includes('hover') || prefetch.has(key(link.url))) return;
    if (prefetch.size >= 8) prefetch.delete(prefetch.keys().next().value);
    prefetch.set(key(link.url), { expires: Date.now() + 2500,
      promise: fetchPage(link.url, AbortSignal.timeout(2500)).catch(() => null) });
  });
  window.addEventListener('popstate', event => { void navigate(location.href, { pop: true, restore: event.state?.scroll }); });
  history.scrollRestoration = 'manual';
  let scrollTimer;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    const current = location.href;
    scrollTimer = setTimeout(() => { if (current === location.href) recordScroll(); }, 100);
  }, { passive: true });
  highlight();
  return navigate;
}
