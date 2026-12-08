export function announceListener(port, workspaceName, detail = '') {
  console.log(`Listening on http://127.0.0.1:${port} · ${workspaceName}${detail ? ` (${detail})` : ''}`);
}
