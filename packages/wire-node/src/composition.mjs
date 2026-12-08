import { internals } from './component.mjs';
import { html, raw } from './html.mjs';
import { data, get, put, identifier, HttpError } from './protocol.mjs';

export const lazyMode = mode => mode === 'defer' ? 'defer' : mode ? 'visible' : null;

export function syncProps(instance, modelValue) {
  const r = internals(instance);
  for (const path of instance.constructor.reactive ?? []) {
    const value = get(r.props, path);
    if (value !== undefined && get(instance.state, path) !== undefined) put(instance.state, path, data(value));
  }
  if (r.model && modelValue !== undefined) put(instance.state, r.model.prop, data(modelValue));
}

export async function renderChild(r, instance, name, props, { key = name, model, lazy } = {}, api) {
  key = String(key);
  if (!key || key.length > 160 || ['constructor', 'prototype', '__proto__'].includes(key) || r.childKeys.has(key) || r.childKeys.size >= 64 || r.depth >= 12) {
    throw new Error('Invalid, duplicate, or excessive nested component keys');
  }
  r.childKeys.add(key);
  const definition = api.definition(name);
  if (!definition) throw new Error(`Unknown child component: ${name}`);
  props = data(props);
  const reactive = definition.Type.reactive ?? [];
  const propsDigest = reactive.map(path => get(props, path) ?? null);
  let binding = null, modelValue;
  if (model != null) {
    const path = typeof model === 'string' ? model : model.path;
    modelValue = get(instance.state, path);
    api.check(r.definition, instance.state, path, modelValue);
    const prop = definition.Type.modelable;
    if (typeof prop !== 'string') throw new Error('Child has no modelable property');
    binding = { path, prop, live: model?.live === true };
  }
  const digest = api.digest(propsDigest, binding, modelValue ?? null, lazyMode(lazy ?? definition.Type.lazy));
  const oldChildren = r.previous?.children ?? {};
  const prior = Object.hasOwn(oldChildren, key) ? oldChildren[key] : null;
  if (prior && prior.name === name && prior.digest === digest) {
    r.children.set(key, prior);
    return html`<template data-wire-keep="${prior.id}"></template>`;
  }
  const token = prior && prior.name === name ? r.childTokens.get(prior.id) : null;
  const old = token?.parent === r.id && token.route === r.context.route && token.name === name ? token : null;
  const childContext = { ...r.context, url: new URL(r.context.url) };
  const updatedProps = old ? { ...old.props } : props;
  if (old) for (const path of reactive) {
    const value = get(props, path);
    if (value !== undefined) {
      if (path.includes('.')) put(updatedProps, path, value);
      else updatedProps[path] = value;
    }
  }
  const child = api.instantiate(name, updatedProps, childContext, old, { parent: r.id, model: binding, depth: r.depth + 1, lazy, childTokens: r.childTokens });
  const childRecord = internals(child);
  childRecord.model = binding;
  childRecord.modelValue = modelValue;
  if (binding) api.check(definition, child.state, binding.prop, modelValue, old?.types);
  if (await child.authorize?.(childContext) === false) throw new HttpError(403, 'Forbidden');
  if (!childRecord.lazy) {
    if (old) { await api.hydrate(child); syncProps(child, modelValue); }
    else await api.start(child);
  } else if (binding) syncProps(child, modelValue);
  const rendered = await api.finish(child, !old);
  (r.effects.nested ??= []).push({ id: rendered.id, effects: rendered.effects });
  r.children.set(key, { name, digest, id: rendered.id });
  return raw(rendered.html);
}

export async function renderIsland(instance, name, options = {}) {
  const r = internals(instance);
  const islands = instance.constructor.islands ?? {};
  if (!identifier(name) || !Object.hasOwn(islands, name) || typeof islands[name] !== 'function') throw new Error(`Unknown island: ${name}`);
  const mode = r.islandTarget === name || r.previous?.islandModes?.[name] === null ? null : lazyMode(options.lazy ?? r.previous?.islandModes?.[name]);
  r.islandModes[name] = mode;
  const content = mode ? (typeof options.placeholder === 'function' ? await options.placeholder.call(instance) : options.placeholder ?? 'Loading…') : await islands[name].call(instance);
  return mode ? html`<div data-wire-island="${name}" data-wire-island-lazy="${mode}">${content}</div>` : html`<div data-wire-island="${name}">${content}</div>`;
}
