import { installBridge } from '../web/bridge.js';
import { framePacket } from '../web/frame-packet.js';

installBridge(() => {
  const target = location.origin === 'null' ? '*' : location.origin;
  const pending = new Map();
  let nextId = 1;

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.macrift !== 'response') return;
    pending.get(message.id)?.(message.result);
  });

  function send(message, transfer = []) {
    return new Promise(resolve => {
      const timeout = setTimeout(() => pending.get(message.id)?.(false), 5000);
      pending.set(message.id, result => {
        clearTimeout(timeout);
        pending.delete(message.id);
        resolve(result);
      });
      window.postMessage({ macrift: 'request', ...message }, target, transfer);
    });
  }

  return {
    call(action, data) { return send({ id: nextId++, action, data }); },
    frame(sample, width, height, format, bytes) {
      const id = nextId++;
      const packet = framePacket(id, sample, width, height, format, bytes).buffer;
      return send({ id, packet }, [packet]);
    },
  };
}, { video: 'auto' });
