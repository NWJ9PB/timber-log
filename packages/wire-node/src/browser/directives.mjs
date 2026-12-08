import { duration, directive, expression, findDirective, owner, readControl, scoped, wireAttributes, writeControl } from './state.mjs';

const metadata = new Set(['id', 'name', 'snapshot', 'csrf', 'endpoint', 'key', 'ignore', 'replace', 'target', 'confirm',
  'isolate', 'current', 'navigate', 'ref', 'stream', 'island', 'lazy', 'transition', 'teleport', 'persist']);
const aliases = new Map([['esc', 'Escape'], ['space', ' '], ['up', 'ArrowUp'], ['down', 'ArrowDown'], ['left', 'ArrowLeft'],
  ['right', 'ArrowRight'], ['delete', 'Delete']]);
const eventMods = new Set(['prevent', 'stop', 'self', 'once', 'window', 'document', 'outside', 'away', 'capture', 'passive',
  'debounce', 'throttle', 'async', 'renderless', 'preserve-scroll', 'norepeat', 'ctrl', 'alt', 'meta', 'shift', 'exact']);
const custom = new Map();
let dragging = null;

export function registerDirective(name, callback) {
  if (custom.has(name)) throw new Error(`Directive already registered: ${name}`);
  custom.set(name, callback);
  return () => custom.delete(name);
}

function timed(mods, fn, fallback = 150) {
  let timer, last = -Infinity;
  return [value => {
    if (mods.includes('debounce')) {
      clearTimeout(timer); timer = setTimeout(() => fn(value), duration(mods, 'debounce', fallback));
    } else if (mods.includes('throttle')) {
      if (performance.now() - last < duration(mods, 'throttle', fallback)) return;
      last = performance.now(); fn(value);
    } else fn(value);
  }, () => clearTimeout(timer)];
}

function targets(el, ctrl, set, mods) {
  const target = el.getAttribute('wire:target') ?? el.getAttribute('wire:target.except');
  const key = findDirective(el, 'model')?.value;
  const words = target ? target.split(/,(?![^()]*\))/).map(word => word.trim()) : key ? [key] : [];
  if (!words.length) return set.size > 0;
  const matched = [...set].some(value => words.some(word => word === value || value.startsWith(`${word}.`) || value.startsWith(`${word}(`)));
  return el.hasAttribute('wire:target.except') || mods.includes('except') ? set.size > 0 && !matched : matched;
}

function confirmAction(el) {
  const ask = findDirective(el, 'confirm');
  if (!ask) return true;
  if (directive(ask.name).mods.includes('prompt')) {
    const split = ask.value.lastIndexOf('|');
    return split >= 0 && window.prompt(ask.value.slice(0, split)) === ask.value.slice(split + 1);
  }
  return window.confirm(ask.value || 'Are you sure?');
}

function action(ctrl, el, value, mods, event) {
  if (!el.isConnected || !confirmAction(el)) return;
  ctrl.invoke(value || '$refresh', event, { trigger: el, async: mods.includes('async'),
    preserveScroll: mods.includes('preserve-scroll'), renderless: mods.includes('renderless'),
    island: el.getAttribute('wire:island') ?? el.closest('[data-wire-island]')?.getAttribute('data-wire-island') }).catch(() => {});
}

function reactiveFlag(el, d, predicate, listen, clean, paint) {
  const { mods, value, kind } = d;
  const loaded = kind === 'loading';
  const classNames = mods.includes('class') ? value.split(/\s+/).filter(Boolean) : [];
  const attrName = mods.includes('attr') && /^(?:disabled|readonly|required|inert|hidden|aria-[\w-]+|data-[\w-]+)$/.test(value) ? value : '';
  const original = { had: attrName && el.hasAttribute(attrName), attr: el.getAttribute(attrName || 'hidden'),
    hidden: el.hidden, display: el.style.display, classes: classNames.map(name => el.classList.contains(name)) };
  const invert = mods.includes('remove');
  const display = ['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'table'].find(v => mods.includes(v));
  let timer, active, visible;
  function apply(on) {
    if (visible === on) return;
    visible = on;
    if (classNames.length) classNames.forEach((name, i) => el.classList.toggle(name, on ? !invert : original.classes[i]));
    else if (attrName) {
      if (on && !invert) el.setAttribute(attrName, attrName.startsWith('aria-') ? 'true' : '');
      else if ((!on && original.had)) el.setAttribute(attrName, original.attr);
      else el.removeAttribute(attrName);
    } else {
      el.hidden = invert ? on : !on;
      if (display) el.style.display = on ? display : original.display;
      if (loaded) el.toggleAttribute('data-wire-visible', !el.hidden);
    }
  }
  function refresh() {
    if (kind === 'dirty' || kind === 'offline') el.setAttribute('data-wire-ready', '');
    const next = !!predicate();
    if (next === active) { if (visible !== undefined) { const last = visible; visible = undefined; apply(last); } return; }
    active = next;
    clearTimeout(timer);
    if (next && loaded && mods.some(m => m.startsWith('delay'))) {
      const presets = { shortest: 50, shorter: 100, short: 150, long: 300, longer: 500, longest: 1000 };
      apply(false); timer = setTimeout(() => { if (active) apply(true); }, duration(mods, 'delay', presets[mods[mods.indexOf('delay') + 1]] ?? 200));
    } else apply(next);
  }
  if (kind === 'offline') { listen(window, 'online', refresh); listen(window, 'offline', refresh); }
  paint.push(refresh);
  clean.push(() => { clearTimeout(timer); apply(false); if (!attrName && !classNames.length) { el.hidden = original.hidden; el.style.display = original.display; } });
}

export function updateBindings(ctrl) {
  const seen = new Set();
  for (const el of scoped(ctrl)) {
    const attrs = wireAttributes(el).filter(a => !['wire:snapshot', 'wire:id', 'wire:csrf'].includes(a.name));
    if (!attrs.length) continue;
    seen.add(el);
    const signature = JSON.stringify(attrs.map(a => [a.name, a.value]));
    const previous = ctrl.bindings.get(el);
    if (previous?.signature === signature) continue;
    previous?.dispose();
    const clean = [], paint = [];
    const listen = (target, name, listener, options) => {
      target.addEventListener(name, listener, options);
      clean.push(() => target.removeEventListener(name, listener, options));
    };
    for (const attr of attrs) {
      const d = { ...directive(attr.name), value: attr.value };
      const { kind, arg, mods, value } = d;
      if (custom.has(kind)) {
        custom.get(kind)({ el, directive: d, component: ctrl.wire, cleanup: fn => clean.push(fn) });
        continue;
      }
      if (kind === 'cloak') { el.removeAttribute(attr.name); continue; }
      if (metadata.has(kind)) continue;
      if (kind === 'model') {
        if (el.type === 'file') {
          listen(el, 'change', () => {
            if (el.files?.length) ctrl.upload?.(value, [...el.files], el, { multiple: el.multiple }).catch(() => {});
          });
          continue;
        }
        const update = event => {
          if (event?.isComposing || (event?.target !== el && !mods.includes('deep'))) return;
          ctrl.edit(value, readControl(el, ctrl.get(value), mods));
        };
        const send = () => ctrl.request(null, { trigger: el, renderless: mods.includes('renderless'), preserveScroll: mods.includes('preserve-scroll') }).catch(() => {});
        const [now, cancel] = timed(mods.includes('live') && !mods.some(m => ['debounce', 'throttle', 'blur', 'change', 'enter'].includes(m)) &&
          !['checkbox', 'radio', 'range'].includes(el.type) && el.tagName !== 'SELECT' ? [...mods, 'debounce'] : mods, send);
        clean.push(cancel);
        const liveAt = mods.indexOf('live');
        const timing = ['blur', 'change', 'enter'].find(m => mods.includes(m)) ?? (mods.includes('lazy') ? 'change' : null);
        const updateTiming = mods.includes('lazy') || (timing && (liveAt < 0 || mods.indexOf(timing) < liveAt)) ? timing : null;
        const defaultEvent = ['SELECT'].includes(el.tagName) || ['checkbox', 'radio'].includes(el.type) ? 'change' : 'input';
        const updateEvent = updateTiming === 'enter' ? 'keydown' : updateTiming ?? defaultEvent;
        listen(el, updateEvent, ev => {
          if (updateTiming === 'enter' && ev.key !== 'Enter') return;
          update(ev);
          if ((liveAt >= 0 || mods.includes('lazy')) && (!timing || timing === updateTiming)) now();
        });
        if (liveAt >= 0 && timing && timing !== updateTiming) listen(el, timing === 'enter' ? 'keydown' : timing, ev => {
          if (timing !== 'enter' || ev.key === 'Enter') { update(ev); now(); }
        });
        if (mods.includes('fill') && (ctrl.get(value) === '' || ctrl.get(value) == null)) ctrl.edit(value, readControl(el, ctrl.get(value), mods), false);
        paint.push(() => writeControl(el, ctrl.get(value)));
        continue;
      }
      if (kind === 'loading' || kind === 'dirty' || kind === 'offline') {
        reactiveFlag(el, d, () => kind === 'offline' ? !navigator.onLine : targets(el, ctrl, kind === 'loading' ? ctrl.targets() : ctrl.dirty(), mods), listen, clean, paint);
        continue;
      }
      if (kind === 'text') { paint.push(() => { const next = String(expression(ctrl, value) ?? ''); if (el.textContent !== next) el.textContent = next; }); continue; }
      if (kind === 'show') {
        const update = () => { el.hidden = !expression(ctrl, value); };
        paint.push(update); continue;
      }
      if (kind === 'bind') {
        if (!/^(?:class|hidden|title|disabled|readonly|required|checked|selected|value|href|aria-[\w-]+|data-[\w-]+)$/.test(arg)) continue;
        const original = el.getAttribute(arg);
        paint.push(() => {
          const next = expression(ctrl, value);
          if (arg === 'href' && (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || /[\\\x00-\x20]/.test(next))) { el.removeAttribute(arg); return; }
          if (arg === 'class') { el.className = [original, typeof next === 'string' ? next : ''].filter(Boolean).join(' '); return; }
          if (['hidden', 'disabled', 'readonly', 'required', 'checked', 'selected'].includes(arg)) el.toggleAttribute(arg, !!next);
          else if (next == null) el.removeAttribute(arg); else el.setAttribute(arg, String(next));
        });
        continue;
      }
      if (kind === 'init') {
        if (!ctrl.initialized.has(el)) { ctrl.initialized.add(el); queueMicrotask(() => action(ctrl, el, value, mods)); }
        continue;
      }
      if (kind === 'poll') {
        const interval = duration([kind, ...mods], kind, 2500);
        const handle = setInterval(() => {
          if (!navigator.onLine || ctrl.busy || (document.hidden && !mods.includes('keep-alive'))) return;
          if (mods.includes('visible')) {
            const r = el.getBoundingClientRect();
            if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth || !el.getClientRects().length) return;
          }
          action(ctrl, el, value, mods);
        }, Math.max(100, interval));
        clean.push(() => clearInterval(handle)); continue;
      }
      if (kind === 'intersect') {
        const index = mods.indexOf('threshold');
        const threshold = index !== -1 ? Math.min(1, Math.max(0, Number(mods[index + 1]) / 100 || 0)) : mods.includes('full') ? 1 : mods.includes('half') ? 0.5 : 0;
        const offset = mods.indexOf('margin');
        const margin = offset >= 0 && /^-?\d+(?:px|%)$/.test(mods[offset + 1]) ? mods[offset + 1] : '0px';
        let wasVisible = false;
        const observer = new IntersectionObserver(entries => {
          for (const entry of entries) {
            const visible = entry.isIntersecting && entry.intersectionRatio >= threshold;
            if (visible !== wasVisible && visible !== (arg === 'leave' || mods.includes('leave'))) {
              action(ctrl, el, value, mods);
              if (mods.includes('once')) observer.disconnect();
            }
            wasVisible = visible;
          }
        }, { threshold, rootMargin: margin, root: mods.includes('parent') ? el.parentElement : null });
        observer.observe(el); clean.push(() => observer.disconnect()); continue;
      }
      if (kind === 'sort') {
        if (arg === 'item') {
          const held = el.getAttribute('draggable');
          el.draggable = true;
          clean.push(() => { if (held === null) el.removeAttribute('draggable'); else el.setAttribute('draggable', held); });
          continue;
        }
        if (arg) continue;
        const container = '[wire\\:sort]';
        const itemSelector = '[wire\\:sort\\:item]';
        const group = el.getAttribute('wire:sort:group');
        let allowed = true;
        listen(el, 'pointerdown', e => {
          const item = e.target.closest(itemSelector);
          const handle = item?.querySelector('[wire\\:sort\\:handle]');
          allowed = !e.target.closest('[wire\\:sort\\:ignore]') && (!handle || handle.contains(e.target));
        });
        listen(el, 'dragstart', e => {
          const item = e.target.closest(itemSelector);
          if (!item || item.closest(container) !== el) return;
          if (!allowed) { e.preventDefault(); return; }
          dragging = { item, el, group };
          e.dataTransfer?.setData('text/plain', item.getAttribute('wire:sort:item'));
        });
        listen(el, 'dragend', () => { dragging = null; });
        listen(el, 'dragover', e => { if (dragging && (el === dragging.el || (group && group === dragging.group))) e.preventDefault(); });
        listen(el, 'drop', e => {
          if (!dragging || (el !== dragging.el && (!group || group !== dragging.group))) return;
          e.preventDefault(); e.stopPropagation();
          const { item, el: old } = dragging;
          dragging = null;
          const target = e.target.closest(itemSelector);
          if (target === item) return;
          const items = [...el.querySelectorAll(itemSelector)].filter(i => i.closest(container) === el && i !== item);
          const rect = target?.getBoundingClientRect();
          const index = items.includes(target) ? items.indexOf(target) + (e.clientY > (rect.top + rect.height / 2) ? 1 : 0) : items.length;
          const args = [item.getAttribute('wire:sort:item'), index];
          if (el !== old) args.push(group);
          ctrl.request({ method: value, args }, { trigger: el }).catch(() => {});
        });
        continue;
      }
      const eventType = arg ? `${kind}:${arg}` : kind;
      const target = mods.includes('window') ? window : mods.includes('outside') || mods.includes('away') || mods.includes('document') ? document : el;
      let fired = false;
      const [call, cancel] = timed(mods, ev => action(ctrl, el, value, mods, ev));
      clean.push(cancel);
      listen(target, eventType, ev => {
        if (mods.includes('self') && ev.target !== el) return;
        if ((mods.includes('outside') || mods.includes('away')) && (el.contains(ev.target) || el.hidden || !el.getClientRects().length)) return;
        if (eventType.startsWith('key')) {
          if (mods.includes('norepeat') && ev.repeat) return;
          const keys = mods.filter(mod => !eventMods.has(mod) && !/^\d/.test(mod));
          if (keys.length && !keys.some(key => (aliases.get(key) ?? key).toLowerCase() === ev.key.toLowerCase())) return;
          for (const key of ['ctrl', 'alt', 'meta', 'shift']) if ((mods.includes(key) || mods.includes('exact')) && ev[`${key}Key`] !== mods.includes(key)) return;
        }
        if (ev.target instanceof Element && owner(ev.target) !== ctrl.el && target === el && ctrl.el.contains(ev.target)) return;
        if (mods.includes('once') && fired) return;
        fired = true;
        if (mods.includes('prevent') || (eventType === 'submit' && !mods.includes('passive'))) ev.preventDefault();
        if (mods.includes('stop')) ev.stopPropagation();
        call(ev);
      }, { capture: mods.includes('capture'), passive: mods.includes('passive') });
    }
    ctrl.bindings.set(el, { signature, paint, dispose: () => clean.forEach(fn => fn()) });
  }
  for (const [el, binding] of ctrl.bindings) if (!seen.has(el)) { binding.dispose(); ctrl.bindings.delete(el); }
  ctrl.paint();
}
