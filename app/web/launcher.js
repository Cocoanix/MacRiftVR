import { createTransport, installBridge } from './bridge.js';

const connect = globalThis.__macriftBridge;
if (connect) {
  installBridge(() => createTransport(connect, macriftWsPort, macriftToken), {
    origin: macriftOrigin,
    video: macriftVideo,
    localMedia: src => connect(macriftToken, 'local-media', src),
  });
}
