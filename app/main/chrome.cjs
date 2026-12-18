const { createHash, randomBytes } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { createServer: createHttpServer } = require('node:http');
const { createServer } = require('node:net');
const { chromium } = require('playwright-core');
const { access, readFile, stat } = require('node:fs/promises');
const { extname, join } = require('node:path');
const { homedir } = require('node:os');
const { fileURLToPath } = require('node:url');

const sampleURL = 'https://immersive-web.github.io/webxr-samples/immersive-vr-session.html';
const videoSampleURL = 'https://immersive-web.github.io/webxr-samples/media/video/bbb-sunflower-540p2-1min.webm';

async function findChrome() {
  for (const base of ['/Applications', join(homedir(), 'Applications')]) {
    const path = join(base, 'Google Chrome.app/Contents/MacOS/Google Chrome');
    if (await access(path).then(() => true, () => false)) return path;
  }
}

function siteURL(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a complete HTTPS address.'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password) {
    throw new Error('Use an HTTPS address or an HTTP address on localhost.');
  }
  const videoId = url.hostname === 'youtu.be' && url.pathname.match(/^\/([\w-]{11})\/?$/)?.[1];
  if (videoId) {
    url.hostname = 'www.youtube.com';
    url.pathname = '/watch';
    url.searchParams.set('v', videoId);
  } else if (['youtube.com', 'm.youtube.com'].includes(url.hostname)) {
    url.hostname = 'www.youtube.com';
  }
  return url;
}

function sendWsFrame(sock, opcode, data) {
  if (sock.destroyed) return;
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  sock.write(header);
  if (len) sock.write(payload);
}

function unmask(payload, mask) {
  const len = payload.length;
  let i = 0;
  while (i < len && ((payload.byteOffset + i) & 3)) {
    payload[i] ^= mask[i & 3];
    i++;
  }
  if (i === len) return;
  const rot = i & 3;
  const mask32 = (mask[rot] | (mask[(rot + 1) & 3] << 8) |
    (mask[(rot + 2) & 3] << 16) | (mask[(rot + 3) & 3] << 24)) >>> 0;
  const words = new Uint32Array(payload.buffer, payload.byteOffset + i, (len - i) >>> 2);
  for (let w = 0; w < words.length; w++) words[w] ^= mask32;
  for (let k = i + words.length * 4; k < len; k++) payload[k] ^= mask[k & 3];
}

function secureOrigin(address) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol === 'file:') return 'file://';
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  return url.origin;
}

const mediaMimeTypes = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
};

function startMediaServer(token) {
  const entries = new Map();
  const server = createHttpServer(async (req, res) => {
    const pathname = (req.url || '').split('?')[0];
    const prefix = '/' + token + '/';
    if (!['GET', 'HEAD'].includes(req.method) || !pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const id = pathname.slice(prefix.length);
    const entry = entries.get(id);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    let info;
    try {
      info = await stat(entry.path);
    } catch {
      res.writeHead(404).end();
      return;
    }
    const headers = {
      'Content-Type': entry.mime,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'no-store',
    };
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` }).end();
        return;
      }
      let start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
      let end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
      if (start >= info.size || end < start) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` }).end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${info.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = createReadStream(entry.path, { start, end });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': info.size });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = createReadStream(entry.path);
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });

  let listening;
  return {
    async register(fileUrl) {
      const filePath = fileURLToPath(fileUrl);
      const info = await stat(filePath);
      if (!info.isFile()) return null;
      for (const [id, existing] of entries) {
        if (existing.path === filePath) return this.url(id);
      }
      if (!listening) {
        listening = new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => resolve(server.address().port));
        });
      }
      await listening;
      const id = randomBytes(16).toString('hex');
      const mime = mediaMimeTypes[extname(filePath).toLowerCase()] || 'application/octet-stream';
      entries.set(id, { path: filePath, mime });
      return this.url(id);
    },
    url(id) {
      return `http://127.0.0.1:${server.address().port}/${token}/${id}`;
    },
    close() {
      entries.clear();
      server.close();
    },
  };
}

function startBridgeSocket({ token, port = 0, allowOrigin, onAction, onFrame, onDisconnect }) {
  const sockets = new Set();
  const server = createServer(sock => {
    sock.setNoDelay(true);
    sockets.add(sock);
    let buf = Buffer.allocUnsafe(4096);
    let used = 0;
    let upgraded = false;
    let clientOrigin = null;
    let fragmented = null;
    let fragmentedOp = 0;

    sock.on('close', () => {
      sockets.delete(sock);
      onDisconnect?.(sock);
    });
    sock.on('error', () => sock.destroy());
    sock.on('data', chunk => {
      if (used + chunk.length > buf.length) {
        const limit = 24 * 1024 * 1024;
        if (used + chunk.length > limit) { sock.destroy(); return; }
        const next = Buffer.allocUnsafe(Math.min(limit, Math.max(buf.length * 2, used + chunk.length)));
        buf.copy(next, 0, 0, used);
        buf = next;
      }
      chunk.copy(buf, used);
      used += chunk.length;

      if (!upgraded) {
        const idx = buf.subarray(0, used).indexOf('\r\n\r\n');
        if (idx < 0 || idx > 8192) {
          if (used > 8192) sock.destroy();
          return;
        }
        const head = buf.subarray(0, idx).toString('utf8');
        const lines = head.split('\r\n');
        const [method, target] = (lines[0] || '').split(' ');
        const headers = Object.fromEntries(lines.slice(1).map(line => {
          const colon = line.indexOf(':');
          return colon > 0 ? [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] : ['', ''];
        }));
        if (method !== 'GET' || target !== '/' + token || !allowOrigin(headers.origin) || !headers['sec-websocket-key']) {
          sock.destroy();
          return;
        }
        clientOrigin = headers.origin;
        const accept = createHash('sha1')
          .update(headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
          .digest('base64');
        sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
        const rest = used - (idx + 4);
        if (rest) buf.copy(buf, 0, idx + 4, used);
        used = rest;
        upgraded = true;
      }

      while (used >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (used < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (used < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (!masked || len > 20 * 1024 * 1024) { sock.destroy(); return; }
        off += 4;
        if (used < off + len) return;
        const payload = buf.subarray(off, off + len);
        unmask(payload, buf.subarray(off - 4, off));

        if (opcode === 0x8) {
          sendWsFrame(sock, 0x8, Buffer.alloc(0));
          sock.end();
          return;
        }
        if (opcode === 0x9) {
          sendWsFrame(sock, 0xA, Buffer.from(payload));
        } else if (opcode === 0xA) {
          // ignore pong
        } else {
          let message = payload;
          let messageOp = opcode;
          if (!fin || opcode === 0x0) {
            if (opcode !== 0x0) {
              fragmentedOp = opcode;
              fragmented = { bytes: payload.length, chunks: [Buffer.from(payload)] };
            } else if (fragmented) {
              fragmented.bytes += payload.length;
              if (fragmented.bytes > 20 * 1024 * 1024) { sock.destroy(); return; }
              fragmented.chunks.push(Buffer.from(payload));
            }
            if (fin && fragmented) {
              message = Buffer.concat(fragmented.chunks, fragmented.bytes);
              messageOp = fragmentedOp;
              fragmented = null;
            } else {
              message = null;
            }
          }
          if (message) {
            if (messageOp === 0x1) {
              let req;
              try { req = JSON.parse(message.toString('utf8')); } catch { req = null; }
              if (req && Number.isInteger(req.id)) {
                Promise.resolve(onAction(req.action, req.data, { sock, origin: clientOrigin })).then(
                  result => sendWsFrame(sock, 0x1, JSON.stringify({ id: req.id, result })),
                  () => sendWsFrame(sock, 0x1, JSON.stringify({ id: req.id, result: false })),
                );
              }
            } else if (messageOp === 0x2 && message.length >= 21) {
              const seq = message.readUInt32LE(0);
              const sample = message.readDoubleLE(4);
              const width = message.readUInt32LE(12);
              const height = message.readUInt32LE(16);
              const format = message[20] === 1 ? 'i420' : 'rgba';
              const bytes = Buffer.from(message.subarray(21));
              Promise.resolve(onFrame({ sample, width, height, format, bytes }, { sock, origin: clientOrigin })).then(
                ok => {
                  const ack = Buffer.allocUnsafe(5);
                  ack.writeUInt32LE(seq, 0);
                  ack[4] = Number(Boolean(ok));
                  sendWsFrame(sock, 0x2, ack);
                },
                () => {
                  const ack = Buffer.allocUnsafe(5);
                  ack.writeUInt32LE(seq, 0);
                  ack[4] = 0;
                  sendWsFrame(sock, 0x2, ack);
                },
              );
            }
          }
        }
        const rem = used - (off + len);
        if (rem) buf.copy(buf, 0, off + len, used);
        used = rem;
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close() {
          for (const sock of sockets) sock.destroy();
          server.close();
        },
      });
    });
  });
}

const IGNORED_CHROME_DEFAULTS = [
  '--disable-background-networking',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-extensions',
  '--disable-sync',
  '--enable-features=CDPScreenshotNewSurface,SkipListAccountsWithoutGaiaCookies',
  '--enable-features=SkipListAccountsWithoutGaiaCookies',
  '--password-store=basic',
  '--use-mock-keychain',
];

async function openChrome({ executablePath, profile, bridgePath, url = null, rift, onStatus, video = 'auto', headless = false }) {
  const script = await readFile(bridgePath, 'utf8');
  const token = randomBytes(32).toString('hex');
  const args = ['--disable-backgrounding-occluded-windows'];
  if (!process.env.PLAYWRIGHT_LEGACY_SCREENSHOT) {
    args.push('--enable-features=CDPScreenshotNewSurface');
  }
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless,
    chromiumSandbox: true,
    viewport: null,
    acceptDownloads: true,
    ignoreDefaultArgs: IGNORED_CHROME_DEFAULTS,
    args,
  });
  const page = context.pages()[0] ?? await context.newPage();
  const cdp = await context.newCDPSession(page).catch(() => null);
  if (cdp) {
    // Restore Chrome's native download location and history instead of Playwright's temp artifact folder.
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => {});
    await cdp.detach().catch(() => {});
  }
  let active = true;
  let framesInFlight = 0;
  let presenting = false;
  let presentingPage;
  let presentingFrame;
  let presentingSock;
  let lastFrameNotice = 0;
  let lastStatus;
  const readyStatus = video === true ? 'Ready to watch in the Rift from Chrome' : 'Ready for Enter VR';
  const redirectStatus = 'Open the final address from MacRiftVR to enable the Rift.';
  const attachedPages = new WeakSet();
  const mediaServer = startMediaServer(token);
  function allowed(address) {
    return url ? address.startsWith(url.origin + '/') : Boolean(secureOrigin(address));
  }
  function currentStatus() {
    if (!active) return '';
    const hasAllowed = context.pages().some(p => allowed(p.url()));
    if (!url) {
      return hasAllowed ? 'Chrome VR ready — open WebXR or play a video' : 'Open an HTTPS site or local file in Chrome for VR';
    }
    return hasAllowed ? readyStatus : redirectStatus;
  }
  function publishStatus(next = currentStatus()) {
    if (next === lastStatus) return;
    lastStatus = next;
    onStatus(next);
  }

  async function handleAction(action, value, sender = {}) {
    if (!active) return false;
    if (sender.page && !allowed(sender.page.url())) return false;
    if (!sender.page && !context.pages().some(p => allowed(p.url()))) return false;
    switch (action) {
      case 'ready': return (await rift.pose()).ready;
      case 'local-media': {
        if (!sender.frame?.url().startsWith('file://') || typeof value !== 'string' || !value.startsWith('file://')) {
          return null;
        }
        return mediaServer.register(value).catch(() => null);
      }
      case 'begin': {
        if (presenting) return false;
        const state = await rift.pose();
        if (presenting || !state.ready) return false;
        presenting = true;
        presentingPage = sender.page;
        presentingFrame = sender.frame;
        presentingSock = sender.sock;
        return state.playArea;
      }
      case 'pose': return presenting && rift.pose();
      case 'frame': {
        if (!presenting || framesInFlight >= 2) return false;
        framesInFlight++;
        try {
          const accepted = await rift.frame(value);
          if (accepted && Date.now() - lastFrameNotice > 1000) {
            lastFrameNotice = Date.now();
            publishStatus('Presenting in the Rift');
          }
          return accepted;
        } finally {
          framesInFlight--;
        }
      }
      case 'end': await end(); return true;
      case 'haptic': return presenting && rift.haptic(value);
      default: return false;
    }
  }

  const wsBridge = await startBridgeSocket({
    token,
    allowOrigin(requestOrigin) {
      if (!active) return false;
      if (requestOrigin === 'null') {
        return context.pages().some(p =>
          allowed(p.url()) && p.frames().some(frame => frame.url().startsWith('file://') || Boolean(secureOrigin(frame.url())))
        );
      }
      if (!secureOrigin(requestOrigin)) return false;
      return context.pages().some(p =>
        allowed(p.url()) && p.frames().some(frame => secureOrigin(frame.url()) === requestOrigin)
      );
    },
    onAction: handleAction,
    onFrame: (value, sender) => handleAction('frame', value, sender),
    onDisconnect(sock) {
      if (presenting && sock === presentingSock) void end();
    },
  });

  async function end() {
    const wasPresenting = presenting;
    presenting = false;
    presentingPage = presentingFrame = presentingSock = undefined;
    if (wasPresenting && rift.running) await rift.end().catch(() => {});
    publishStatus();
  }

  function attachPage(targetPage) {
    if (attachedPages.has(targetPage)) return;
    attachedPages.add(targetPage);
    targetPage.on('close', () => {
      if (presenting && presentingPage === targetPage) void end();
      if (active && context.pages().length === 0) void context.close().catch(() => {});
      else if (active && !presenting) publishStatus();
    });
    targetPage.on('framenavigated', frame => {
      if ((presenting && presentingPage === targetPage && frame === targetPage.mainFrame()) ||
          (presenting && frame === presentingFrame)) {
        void end();
      } else if (active && !presenting && frame === targetPage.mainFrame()) {
        publishStatus();
      }
    });
    targetPage.on('framedetached', frame => {
      if (presenting && frame === presentingFrame) void end();
    });
    // Same-document navigation keeps the viewer alive. A replacement page releases it.
    targetPage.on('domcontentloaded', () => {
      if (presenting && presentingPage === targetPage) void end();
      else if (active && !presenting) publishStatus();
    });
    targetPage.on('console', message => {
      if (message.text().startsWith('MacRiftVR WebXR:')) publishStatus(message.text());
    });
  }

  context.on('close', () => {
    active = false;
    wsBridge.close();
    mediaServer.close();
    void end();
  });
  context.on('page', attachPage);
  for (const existing of context.pages()) attachPage(existing);

  try {
    await context.exposeBinding('__macriftBridge', async (source, capability, action, value) => {
      if (capability !== token || !active || !allowed(source.page.url())) return false;
      if (source.frame !== source.page.mainFrame() && !secureOrigin(source.frame.url())) return false;
      return handleAction(action, value, { page: source.page, frame: source.frame });
    });
    await context.addInitScript({ content: '(() => { const macriftOrigin = ' + JSON.stringify(url ? url.origin : null) +
      '; const macriftToken = ' + JSON.stringify(token) + '; const macriftVideo = ' + JSON.stringify(video) +
      '; const macriftWsPort = ' + JSON.stringify(wsBridge.port) +
      ';\n' + script + '\n})();' });
    const response = await page.goto(url ? url.href : 'chrome://newtab', { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (response && response.status() >= 400) throw new Error('The Chrome page returned HTTP ' + response.status() + '.');
    publishStatus();
    return {
      context, page,
      async openSample(sample, needsVideo) {
        if (!allowed(sample.href) || (needsVideo && video === false)) {
          throw new Error('Close the current Chrome VR session to open this sample from the headset.');
        }
        const tab = await context.newPage();
        try {
          const response = await tab.goto(sample.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
          if (response && response.status() >= 400) throw new Error('The Chrome sample returned HTTP ' + response.status() + '.');
          await tab.bringToFront();
        } catch (error) {
          await tab.close().catch(() => {});
          throw error;
        }
      },
    };
  } catch (error) {
    wsBridge.close();
    mediaServer.close();
    await context.close().catch(() => {});
    throw error;
  }
}

module.exports = { findChrome, openChrome, sampleURL, siteURL, startBridgeSocket, videoSampleURL };
