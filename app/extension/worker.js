import { bridgePort, bridgePath } from './bridge-config.json';

const actions = new Set(['ready', 'begin', 'pose', 'haptic', 'end']);
const maxFrameBytes = 21 + 2688 * 1600 * 4;
const activePorts = new Map();

function disconnectSites(origins) {
  for (const [port, connection] of activePorts) {
    if (origins.includes(connection.origin)) connection.close();
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url === chrome.runtime.getURL('popup.html') && message?.type === 'site-disabled') {
    disconnectSites([message.origin]);
    respond(true);
  }
});
chrome.permissions.onRemoved.addListener(({ origins = [] }) => disconnectSites(origins));

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'macrift-vr' || !port.sender?.tab || !port.sender.url) {
    port.disconnect();
    return;
  }
  const url = new URL(port.sender.url);
  const origin = url.protocol + '//' + url.hostname + '/*';
  const registration = chrome.scripting.getRegisteredContentScripts({ ids: ['relay-' + origin] })
    .then(scripts => scripts.length > 0, () => false);
  let socket;
  let connected;
  let closed = false;

  function disconnect() {
    closed = true;
    activePorts.delete(port);
    if (socket?.readyState < WebSocket.CLOSING) socket.close();
  }
  function closePort() {
    disconnect();
    port.disconnect();
  }
  activePorts.set(port, { origin, close: closePort });
  port.onDisconnect.addListener(disconnect);

  function openSocket() {
    socket = new WebSocket('ws://127.0.0.1:' + bridgePort + '/' + bridgePath);
    socket.binaryType = 'arraybuffer';
    socket.onclose = () => { if (!closed) closePort(); };
    socket.onmessage = ({ data }) => {
      if (closed) return;
      if (typeof data === 'string') {
        port.postMessage(JSON.parse(data));
      } else if (data.byteLength === 5) {
        const ack = new DataView(data);
        port.postMessage({ id: ack.getUint32(0, true), result: Boolean(ack.getUint8(4)) });
      }
    };
    return new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
  }

  port.onMessage.addListener(async message => {
    const { id, action, packet, data } = message;
    if (!Number.isSafeInteger(id) || closed) return;
    const frame = packet instanceof ArrayBuffer && packet.byteLength >= 21 && packet.byteLength <= maxFrameBytes;
    const valid = frame ? new DataView(packet).getUint32(0, true) === id : actions.has(action);
    if (!valid) {
      port.postMessage({ id, result: false });
      return;
    }
    try {
      if (!await registration) { closePort(); return; }
      if (closed) return;
      await (connected ??= openSocket());
      if (!closed) socket.send(frame ? packet : JSON.stringify({ id, action, data }));
    } catch {
      if (!closed) port.postMessage({ id, result: false });
    }
  });
});
