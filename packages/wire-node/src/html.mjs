import { parseFragment } from 'parse5';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => entities[char]);

class Markup {
  constructor(value) { this.value = value; Object.freeze(this); }
  toString() { return this.value; }
}

export const raw = value => new Markup(String(value ?? ''));
const interpolate = value => value instanceof Markup ? value.value : Array.isArray(value) ? value.map(interpolate).join('') : escape(value);

export function html(strings, ...values) {
  if (!Array.isArray(strings?.raw)) throw new TypeError('Use html as a tagged template');
  return raw(strings.reduce((out, text, i) => out + text + (i < values.length ? interpolate(values[i]) : ''), ''));
}

export function decorateRoot(markup, attributes) {
  const text = String(markup);
  const { childNodes } = parseFragment(text, { sourceCodeLocationInfo: true });
  const nodes = childNodes.filter(node => node.nodeName !== '#comment' && !(node.nodeName === '#text' && !node.value.trim()));
  const [root] = nodes;
  if (nodes.length !== 1 || !root?.tagName || root.tagName === 'template' || !root.sourceCodeLocation?.startTag) {
    throw new Error('A component must render exactly one root HTML element');
  }
  if (root.attrs.some(attr => Object.hasOwn(attributes, attr.name))) throw new Error('Root uses a reserved framework attribute');
  const attrs = Object.entries(attributes).map(([key, value]) => ` ${key}="${escape(value)}"`).join('');
  const start = root.sourceCodeLocation.startTag.startOffset;
  const offset = start + /^<[^\s/>]+/.exec(text.slice(start))[0].length;
  return text.slice(0, offset) + attrs + text.slice(offset);
}
