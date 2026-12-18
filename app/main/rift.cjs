const { spawn } = require('node:child_process');
const { once } = require('node:events');

class Rift {
  child;
  queue = [];
  data = Buffer.alloc(0);

  constructor(binary, onLog, onExit, homeAssets) {
    this.binary = binary;
    this.onLog = onLog;
    this.onExit = onExit;
    this.homeAssets = homeAssets;
  }

  get running() { return Boolean(this.child); }

  async start(options, mode = ['cv1']) {
    if (this.child) return;
    const args = ['--driver', ...mode, '--macrift-web'];
    if (this.homeAssets) args.push('--macrift-home-assets', this.homeAssets);
    if (options.theme === 'light') args.push('--macrift-home-light');
    if (options.homeHands) args.push('--macrift-home-hands');
    if (options.desktopView) {
      const { zoom, size, border } = options.desktopView;
      args.push('--macrift-desktop-view', String(zoom), String(size), border ? '1' : '0');
    }
    if (options.grid) args.push('--test-scene');
    if (options.ipd) args.push('--ipd', String(options.ipd));
    if (options.room) {
      const room = options.room;
      args.push('--room', String(room.eyeHeight), String(room.width), String(room.depth));
    }
    if (options.verbose) args.push('--verbose');
    const child = spawn(this.binary, args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.data = Buffer.alloc(0);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', this.onLog);
    }
    child.on('error', error => this.fail(error));
    child.stdio[3].on('data', incoming => this.receive(incoming));
    child.stdio[3].on('error', error => this.fail(error));
    child.stdio[3].on('end', () => this.fail(new Error('The headset service disconnected.')));
    child.once('close', (code, signal) => {
      this.fail(new Error('The headset service stopped.'));
      this.child = undefined;
      this.onExit(code, signal);
    });
    try {
      await this.request(Buffer.from('P'));
    } catch (error) {
      this.child?.kill();
      throw error;
    }
  }

  fail(error) {
    for (const pending of this.queue.splice(0)) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  receive(chunk) {
    this.data = Buffer.concat([this.data, chunk]);
    while (this.data.length >= 4) {
      const size = this.data.readUInt32LE();
      if (size === 0 || size > 65536) {
        this.fail(new Error('Invalid response from the headset service.'));
        this.child?.kill();
        return;
      }
      if (this.data.length < size + 4) return;
      const pending = this.queue.shift();
      if (pending) {
        clearTimeout(pending.timer);
        try {
          pending.resolve(JSON.parse(this.data.subarray(4, size + 4).toString('utf8')));
        } catch (error) {
          pending.reject(error);
        }
      }
      this.data = this.data.subarray(size + 4);
    }
  }

  request(header, payload) {
    if (!this.child || this.child.stdio[3].destroyed) {
      return Promise.reject(new Error('Start the headset service in MacRiftVR first.'));
    }
    if (this.queue.length >= 16) return Promise.reject(new Error('The headset service is busy.'));
    const socket = this.child.stdio[3];
    const length = Buffer.alloc(4);
    length.writeUInt32LE(header.length + (payload?.length ?? 0));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('The headset service timed out.'));
        this.child?.kill();
      }, 4000);
      this.queue.push({ resolve, reject, timer });
      socket.cork();
      socket.write(length);
      socket.write(header);
      if (payload) socket.write(payload);
      socket.uncork();
    });
  }

  pose() { return this.request(Buffer.from('P')); }
  calibration() { return this.request(Buffer.from('D')); }
  grid(enabled) { return this.request(Buffer.from([71, Number(enabled)])); }
  homeHands(enabled) { return this.request(Buffer.from([74, Number(enabled)])); }
  homeUpdate() { return this.request(Buffer.from('Q')); }

  captureRoom(room) {
    const message = Buffer.alloc(13);
    message[0] = 67;
    message.writeFloatLE(room.eyeHeight, 1);
    message.writeFloatLE(room.width, 5);
    message.writeFloatLE(room.depth, 9);
    return this.request(message);
  }
  end() { return this.request(Buffer.from('E')); }
  recenter() { return this.request(Buffer.from('R')); }

  frame(value) {
    if (!value || !Number.isSafeInteger(value.sample) || value.sample <= 0 ||
        !Number.isInteger(value.width) || value.width < 2 || value.width > 2688 ||
        !Number.isInteger(value.height) || value.height < 1 || value.height > 1600) return false;
    const i420 = value.format === 'i420';
    if (i420 ? (value.width % 8 !== 0 || value.height % 4 !== 0) : value.width % 2 !== 0) return false;
    const size = i420 ? (value.width * value.height * 3) / 2 : value.width * value.height * 4;
    let pixels;
    if (value.bytes instanceof Uint8Array) {
      if (value.bytes.byteLength !== size) return false;
      pixels = Buffer.isBuffer(value.bytes)
        ? value.bytes
        : Buffer.from(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength);
    } else {
      const encoded = value.data ?? value.rgba;
      if (typeof encoded !== 'string' || encoded.length !== Math.ceil(size / 3) * 4) return false;
      pixels = Buffer.from(encoded, 'base64');
      if (size !== pixels.length) return false;
    }
    const header = Buffer.alloc(17);
    header[0] = i420 ? 89 : 70;
    header.writeBigUInt64LE(BigInt(value.sample), 1);
    header.writeUInt32LE(value.width, 9);
    header.writeUInt32LE(value.height, 13);
    return this.request(header, pixels).then(result => result.ok);
  }

  haptic(value) {
    if (!value || !['left', 'right'].includes(value.hand) ||
        !Number.isFinite(value.intensity) || !Number.isFinite(value.duration)) return false;
    const header = Buffer.alloc(10);
    header[0] = 72;
    header[1] = Number(value.hand === 'right');
    header.writeFloatLE(Math.min(1, Math.max(0, value.intensity)), 2);
    header.writeFloatLE(Math.min(1000, Math.max(0, value.duration)) / 1000, 6);
    return this.request(header).then(result => result.ok);
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    const exit = once(child, 'close');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3500);
    child.kill('SIGTERM');
    try { await exit; } finally { clearTimeout(timer); }
  }
}

module.exports = { Rift };
