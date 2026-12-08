import { directive, findDirective, scoped } from './state.mjs';

export async function readResponse(response, onChunk) {
  if (!response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
    const body = await response.json();
    if (!response.ok) throw httpError(response.status, body.error?.message);
    return body;
  }
  let remaining = '', result;
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    remaining += part;
    let index;
    while ((index = remaining.indexOf('\n')) !== -1) {
      const line = remaining.slice(0, index);
      remaining = remaining.slice(index + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      if (message.type === 'result') result = message;
      else if (message.type === 'error') throw httpError(message.error.status, message.error.message);
      else if (message.type === 'stream') onChunk(message);
    }
  }
  if (remaining.trim() || !result) throw new Error('Incomplete component response');
  return result;
}

export function httpError(status, message) { return Object.assign(new Error(message ?? `HTTP ${status}`), { status }); }

export function applyStream(ctrl, { target, html, replace }) {
  for (const el of scoped(ctrl)) {
    const attr = findDirective(el, 'stream');
    if (!attr || attr.value !== target) continue;
    if (replace || directive(attr.name).mods.includes('replace')) el.innerHTML = html;
    else el.insertAdjacentHTML('beforeend', html);
  }
}

export function transmitFile(ctrl, path, file, onProgress, { requests }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    requests.add(xhr);
    xhr.open('POST', `${ctrl.endpoint}/upload?field=${encodeURIComponent(path)}`);
    xhr.setRequestHeader('x-wire-snapshot', ctrl.snapshot);
    xhr.setRequestHeader('x-wire-csrf', ctrl.csrf);
    xhr.setRequestHeader('x-wire-filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.responseType = 'json';
    xhr.timeout = 60_000;
    xhr.upload.addEventListener('progress', ev => { if (ev.lengthComputable) onProgress(Math.round(ev.loaded * 100 / ev.total)); });
    xhr.addEventListener('loadend', () => requests.delete(xhr));
    xhr.addEventListener('load', () => xhr.status === 201 ? resolve(xhr.response) : reject(httpError(xhr.status, xhr.response?.error?.message)));
    xhr.addEventListener('error', () => reject(new Error('Upload failed')));
    xhr.addEventListener('abort', () => reject(new DOMException('Upload cancelled', 'AbortError')));
    xhr.addEventListener('timeout', () => reject(new Error('Upload timed out')));
    xhr.send(file);
  });
}
