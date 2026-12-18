const target = location.origin === 'null' ? '*' : location.origin;
const pending = new Set();
let connection;

function reply(id, result) {
  pending.delete(id);
  window.postMessage({ macrift: 'response', id, result }, target);
}

function connect() {
  const port = chrome.runtime.connect({ name: 'macrift-vr' });
  port.onMessage.addListener(({ id, result }) => {
    if (pending.has(id)) reply(id, result);
  });
  port.onDisconnect.addListener(() => {
    // Reading lastError handles extension reloads and rejected connections.
    void chrome.runtime.lastError;
    connection = undefined;
    for (const id of pending) reply(id, false);
  });
  return port;
}

window.addEventListener('message', event => {
  if (event.source !== window || event.origin !== location.origin) return;
  const message = event.data;
  if (message?.macrift !== 'request' || !Number.isSafeInteger(message.id) || pending.has(message.id)) return;
  if (message.action === 'begin' && !navigator.userActivation.isActive) {
    reply(message.id, false);
    return;
  }
  pending.add(message.id);
  try {
    connection ??= connect();
    connection.postMessage(message);
  } catch {
    reply(message.id, false);
  }
});
