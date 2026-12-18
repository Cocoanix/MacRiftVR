const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { startBridgeSocket } = require('./chrome.cjs');

async function startExtensionBridge({ directory, rift, available, canBegin, onStatus }) {
  const [manifest, config] = await Promise.all(['manifest.json', 'bridge-config.json'].map(async name =>
    JSON.parse(await readFile(join(directory, name), 'utf8'))
  ));
  // Chrome derives the unpacked extension ID from the manifest's public key.
  const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
    .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  const extensionOrigin = 'chrome-extension://' + id;
  let owner;
  let ending;
  let closed = false;
  let framePending = false;
  let lastFrameNotice = 0;

  async function end(sock = owner) {
    if (!sock || sock !== owner) return ending;
    owner = undefined;
    onStatus('');
    if (rift.running) {
      ending = rift.end().catch(() => {}).finally(() => { ending = undefined; });
      await ending;
    }
  }

  const server = await startBridgeSocket({
    token: config.bridgePath,
    port: config.bridgePort,
    allowOrigin: origin => origin === extensionOrigin,
    async onAction(action, data, { sock }) {
      if (closed || !rift.running) return false;
      if (action === 'ready') return available() && (await rift.pose()).ready;
      if (action === 'begin') {
        if (owner || ending || !available() || !await canBegin()) return false;
        const state = await rift.pose();
        if (closed || sock.destroyed || owner || ending || !available() || !state.ready) return false;
        owner = sock;
        lastFrameNotice = 0;
        onStatus('Extension connected to the Rift.');
        return state.playArea;
      }
      if (sock !== owner) return false;
      switch (action) {
        case 'pose': return rift.pose();
        case 'haptic': return rift.haptic(data);
        case 'end': await end(sock); return true;
        default: return false;
      }
    },
    async onFrame(frame, { sock }) {
      if (sock !== owner || framePending) return false;
      framePending = true;
      try {
        const accepted = await rift.frame(frame);
        if (accepted && owner === sock && !lastFrameNotice) {
          lastFrameNotice = Date.now();
          onStatus('Presenting in the Rift from your Chrome profile.');
        }
        return accepted;
      } finally {
        framePending = false;
      }
    },
    onDisconnect(sock) { void end(sock); },
  });

  return {
    end,
    close() {
      closed = true;
      server.close();
      return end();
    },
    get presenting() { return Boolean(owner || ending); },
  };
}

module.exports = { startExtensionBridge };
