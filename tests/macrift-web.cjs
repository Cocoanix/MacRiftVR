const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { chromium } = require('playwright-core');
const { startExtensionBridge } = require('../app/main/extension.cjs');
const { Rift } = require('../app/main/rift.cjs');
const { openChrome, findChrome, siteURL } = require('../app/main/chrome.cjs');

function renderPage(contextType, stencil) {
  return `<!doctype html><meta charset="utf-8"><button id="start">Enter VR</button>
<output id="result">Waiting</output><canvas id="canvas"></canvas><script>
start.onclick = async () => {
  try {
    const xr = await navigator.xr.requestSession('immersive-vr', {optionalFeatures: ['local-floor']});
    window.__xr = xr;
    const gl = canvas.getContext(${JSON.stringify(contextType)}, {xrCompatible: true, stencil: ${Boolean(stencil)}});
    const layer = new XRWebGLLayer(xr, gl, {stencil: ${Boolean(stencil)}});
    xr.updateRenderState({baseLayer: layer});
    const ref = await xr.requestReferenceSpace('local-floor');
    function tick(time, frame) {
      xr.requestAnimationFrame(tick);
      const pose = frame.getViewerPose(ref);
      if (!pose) return;
      const active = xr.renderState.baseLayer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, active.framebuffer);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Incomplete XR framebuffer: ' + gl.checkFramebufferStatus(gl.FRAMEBUFFER));
      }
      gl.enable(gl.SCISSOR_TEST);
      for (const view of pose.views) {
        const vp = active.getViewport(view);
        gl.scissor(vp.x, vp.y, vp.width, vp.height);
        gl.clearColor(view.eye === 'left' ? 1 : 0, view.eye === 'right' ? 1 : 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const err = gl.getError();
      if (err !== gl.NO_ERROR) throw new Error('WebGL error: ' + err);
      result.textContent = pose.views.length + ' stereo views, inputs: ' + xr.inputSources.length;
    }
    xr.requestAnimationFrame(tick);
  } catch (error) { result.textContent = error.stack; }
};
</script>`;
}

(async () => {
  const embed = createServer((req, res) => {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const contextType = query.get('context') === 'webgl' ? 'webgl' : 'webgl2';
    const stencil = query.get('stencil') === '1';
    res.writeHead(200, {'Content-Type': 'text/html'}).end(renderPage(contextType, stencil));
  });
  embed.listen(0, '127.0.0.1');
  await once(embed, 'listening');
  const embedBase = 'http://localhost:' + embed.address().port + '/';
  const local = createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname === '/video') {
      res.writeHead(200, {'Content-Type': 'text/html'}).end(
        '<!doctype html><meta charset="utf-8"><canvas id="src" width="320" height="180" style="display:none"></canvas>' +
        '<video id="vid" autoplay muted playsinline></video><script>' +
        'const ctx = src.getContext("2d"); ctx.fillStyle = "#2b4b80"; ctx.fillRect(0, 0, 320, 180);' +
        'vid.srcObject = src.captureStream(30);</script>',
      );
      return;
    }
    if (reqUrl.pathname === '/iframe') {
      res.writeHead(200, {'Content-Type': 'text/html'}).end(
        `<!doctype html><meta charset="utf-8">` +
        `<iframe id="blocked" src="${embedBase}"></iframe>` +
        `<iframe id="legacy" allow="monetization; xr" src="${embedBase}"></iframe>` +
        `<iframe id="game" allow="xr-spatial-tracking" src="${embedBase}"></iframe>`,
      );
      return;
    }
    const query = reqUrl.searchParams;
    const contextType = query.get('context') === 'webgl' ? 'webgl' : 'webgl2';
    const stencil = query.get('stencil') === '1';
    const headers = { 'Content-Type': 'text/html' };
    if (reqUrl.pathname === '/strict') {
      headers['Content-Security-Policy'] = "script-src 'nonce-macrift-test'; connect-src 'none'";
    }
    res.writeHead(200, headers).end(renderPage(contextType, stencil).replace('<script>', '<script nonce="macrift-test">'));
  });
  local.listen(0, '127.0.0.1');
  await once(local, 'listening');
  const profile = await mkdtemp(join(tmpdir(), 'macrift-web-smoke-'));
  const rift = new Rift(resolve('build/native/daemon/metalvrd'), text => process.stderr.write(text), () => {});
  let browser;
  try {
    await rift.start({}, ['sim', '--headset', 'rift-cv1', '--port', '41872', '--no-animate']);
    const pose = await rift.pose();
    assert.equal(pose.ready, true);
    assert.equal(pose.views.length, 22);
    const base = 'http://127.0.0.1:' + local.address().port + '/';
    const original = rift.frame.bind(rift);
    let frame;
    let acceptedCount = 0;
    rift.frame = async (value) => {
      const accepted = await original(value);
      if (accepted) {
        acceptedCount++;
        if (!frame) frame = value;
      }
      return accepted;
    };
    const errors = [];
    browser = await openChrome({ executablePath: await findChrome(), profile, bridgePath: resolve('app/generated/chrome-bridge.js'),
      url: siteURL(base), rift, onStatus: text => console.log('Chrome status:', text), headless: true });
    browser.page.on('pageerror', error => errors.push(error.message));
    browser.page.on('console', message => {
      const text = message.text();
      if (message.type() === 'error' || text.startsWith('WebGL:') || text.startsWith('MacRiftVR WebXR:')) {
        errors.push(text);
      }
    });
    assert.equal(await browser.page.evaluate(() => navigator.xr.isSessionSupported('immersive-vr')), true);
    assert.equal(await browser.page.evaluate(() =>
      typeof XRWebGLBinding === 'function' &&
      typeof XRProjectionLayer === 'function' &&
      typeof XRQuadLayer === 'function' &&
      typeof XRCylinderLayer === 'function'), true);
    assert.equal(await browser.page.evaluate(() => window.__macriftBridge('incorrect-token', 'pose')), false);
    for (const path of ['', '?context=webgl', '?context=webgl&stencil=1']) {
      frame = undefined;
      acceptedCount = 0;
      if (path) await browser.page.goto(base + path, { waitUntil: 'domcontentloaded' });
      await browser.page.locator('#start').click();
      await browser.page.waitForFunction(() => document.querySelector('#result').textContent.startsWith('2 stereo views'), { timeout: 8000 });
      for (let i = 0; acceptedCount < 3 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
      const startCount = acceptedCount;
      const t0 = performance.now();
      for (let i = 0; acceptedCount - startCount < 30 && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 10));
      const elapsed = performance.now() - t0;
      assert.ok(frame, 'No stereo frame accepted for ' + (path || 'webgl2'));
      assert.equal(frame.width, 1792);
      assert.equal(frame.height, 1068);
      assert.equal(frame.format, 'i420');
      assert.ok(frame.bytes instanceof Uint8Array);
      const fps = ((acceptedCount - startCount) * 1000) / elapsed;
      console.log('Measured', path || 'webgl2', frame.width + 'x' + frame.height, fps.toFixed(1) + ' fps');
      assert.ok(fps >= 42, 'Expected >= 42 fps (CV1 45 Hz pacing threshold) at ' + frame.width + 'x' + frame.height + ', got ' + fps.toFixed(1));
      const yPlaneSize = frame.width * frame.height;
      const uvPlaneSize = yPlaneSize / 4;
      const yRow = Math.floor(frame.height / 2);
      const uvRow = Math.floor(yRow / 2);
      const lx = Math.floor(frame.width / 4);
      const rx = Math.floor((frame.width * 3) / 4);
      const leftY = frame.bytes[yRow * frame.width + lx];
      const rightY = frame.bytes[yRow * frame.width + rx];
      const leftU = frame.bytes[yPlaneSize + uvRow * (frame.width / 2) + Math.floor(lx / 2)];
      const rightU = frame.bytes[yPlaneSize + uvRow * (frame.width / 2) + Math.floor(rx / 2)];
      const leftV = frame.bytes[yPlaneSize + uvPlaneSize + uvRow * (frame.width / 2) + Math.floor(lx / 2)];
      const rightV = frame.bytes[yPlaneSize + uvPlaneSize + uvRow * (frame.width / 2) + Math.floor(rx / 2)];
      assert.ok(Math.abs(leftY - 54) <= 2 && Math.abs(leftU - 99) <= 2 && Math.abs(leftV - 255) <= 2,
        `Unexpected left red I420: Y=${leftY} U=${leftU} V=${leftV}`);
      assert.ok(Math.abs(rightY - 182) <= 2 && Math.abs(rightU - 30) <= 2 && Math.abs(rightV - 13) <= 2,
        `Unexpected right green I420: Y=${rightY} U=${rightU} V=${rightV}`);
      await browser.page.evaluate(() => window.__xr?.end());
    }
    const layerCases = [
      {
        name: 'projection-texture',
        contextType: 'webgl2',
        script: `
          const xr = await navigator.xr.requestSession('immersive-vr', {optionalFeatures: ['local-floor', 'layers']});
          window.__xr = xr;
          const gl = canvas.getContext('webgl2', {xrCompatible: true});
          const binding = new XRWebGLBinding(xr, gl);
          const proj = binding.createProjectionLayer({textureType: 'texture'});
          xr.updateRenderState({layers: [proj]});
          const ref = await xr.requestReferenceSpace('local-floor');
          const fbo = gl.createFramebuffer();
          function tick(time, frame) {
            xr.requestAnimationFrame(tick);
            const pose = frame.getViewerPose(ref);
            if (!pose) return;
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.enable(gl.SCISSOR_TEST);
            for (const view of pose.views) {
              const sub = binding.getViewSubImage(proj, view);
              gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sub.colorTexture, 0);
              const vp = sub.viewport;
              gl.scissor(vp.x, vp.y, vp.width, vp.height);
              gl.clearColor(view.eye === 'left' ? 1 : 0, view.eye === 'right' ? 1 : 0, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
            }
            const err = gl.getError();
            if (err !== gl.NO_ERROR) throw new Error('WebGL error: ' + err);
            result.textContent = 'layers ' + pose.views.length;
          }
          xr.requestAnimationFrame(tick);
        `,
        expectLeft: [54, 99, 255],
        expectRight: [182, 30, 13],
      },
      {
        name: 'projection-texture-array',
        contextType: 'webgl2',
        script: `
          const xr = await navigator.xr.requestSession('immersive-vr', {requiredFeatures: ['layers']});
          window.__xr = xr;
          const gl = canvas.getContext('webgl2', {xrCompatible: true});
          const binding = new XRWebGLBinding(xr, gl);
          const proj = binding.createProjectionLayer({textureType: 'texture-array'});
          xr.updateRenderState({layers: [proj]});
          const ref = await xr.requestReferenceSpace('local');
          const fbo = gl.createFramebuffer();
          function tick(time, frame) {
            xr.requestAnimationFrame(tick);
            const pose = frame.getViewerPose(ref);
            if (!pose) return;
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            for (const view of pose.views) {
              const sub = binding.getViewSubImage(proj, view);
              gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, sub.colorTexture, 0, sub.imageIndex);
              gl.clearColor(view.eye === 'left' ? 1 : 0, view.eye === 'right' ? 1 : 0, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
            }
            const err = gl.getError();
            if (err !== gl.NO_ERROR) throw new Error('WebGL error: ' + err);
            result.textContent = 'layers ' + pose.views.length;
          }
          xr.requestAnimationFrame(tick);
        `,
        expectLeft: [54, 99, 255],
        expectRight: [182, 30, 13],
      },
      {
        name: 'projection-webgl1',
        contextType: 'webgl',
        script: `
          const xr = await navigator.xr.requestSession('immersive-vr', {requiredFeatures: ['layers']});
          window.__xr = xr;
          const gl = canvas.getContext('webgl', {xrCompatible: true});
          const binding = new XRWebGLBinding(xr, gl);
          const proj = binding.createProjectionLayer({textureType: 'texture'});
          xr.updateRenderState({layers: [proj]});
          const ref = await xr.requestReferenceSpace('local');
          const fbo = gl.createFramebuffer();
          function tick(time, frame) {
            xr.requestAnimationFrame(tick);
            const pose = frame.getViewerPose(ref);
            if (!pose) return;
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.enable(gl.SCISSOR_TEST);
            for (const view of pose.views) {
              const sub = binding.getViewSubImage(proj, view);
              gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sub.colorTexture, 0);
              const vp = sub.viewport;
              gl.scissor(vp.x, vp.y, vp.width, vp.height);
              gl.clearColor(view.eye === 'left' ? 1 : 0, view.eye === 'right' ? 1 : 0, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
            }
            const err = gl.getError();
            if (err !== gl.NO_ERROR) throw new Error('WebGL error: ' + err);
            result.textContent = 'layers ' + pose.views.length;
          }
          xr.requestAnimationFrame(tick);
        `,
        expectLeft: [54, 99, 255],
        expectRight: [182, 30, 13],
      },
      {
        name: 'quad-and-cylinder-layers',
        contextType: 'webgl2',
        script: `
          const xr = await navigator.xr.requestSession('immersive-vr', {requiredFeatures: ['layers']});
          window.__xr = xr;
          const gl = canvas.getContext('webgl2', {xrCompatible: true});
          const binding = new XRWebGLBinding(xr, gl);
          const proj = binding.createProjectionLayer({textureType: 'texture-array'});
          const viewer = await xr.requestReferenceSpace('viewer');
          const quad = binding.createQuadLayer({
            space: viewer,
            transform: new XRRigidTransform({x: 0, y: 0, z: -2}),
            viewPixelWidth: 64,
            viewPixelHeight: 64,
            width: 3,
            height: 3,
            layout: 'stereo-left-right',
          });
          const cyl = binding.createCylinderLayer({
            space: viewer,
            viewPixelWidth: 64,
            viewPixelHeight: 64,
            radius: 1.5,
            centralAngle: Math.PI * 0.75,
            aspectRatio: 1,
            layout: 'mono',
          });
          xr.updateRenderState({layers: [proj, quad, cyl]});
          const fbo = gl.createFramebuffer();
          function tick(time, frame) {
            xr.requestAnimationFrame(tick);
            const pose = frame.getViewerPose(viewer);
            if (!pose) return;
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            for (const view of pose.views) {
              const sub = binding.getViewSubImage(proj, view);
              gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, sub.colorTexture, 0, sub.imageIndex);
              gl.clearColor(1, 0, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
              const qSub = binding.getSubImage(quad, frame, view.eye);
              gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, qSub.colorTexture, 0);
              gl.enable(gl.SCISSOR_TEST);
              gl.scissor(qSub.viewport.x, qSub.viewport.y, qSub.viewport.width, qSub.viewport.height);
              gl.clearColor(0, 1, 0, 1);
              gl.clear(gl.COLOR_BUFFER_BIT);
              gl.disable(gl.SCISSOR_TEST);
            }
            const cSub = binding.getSubImage(cyl, frame);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, cSub.colorTexture, 0);
            gl.clearColor(0, 0, 0.5, 0.5);
            gl.clear(gl.COLOR_BUFFER_BIT);
            const err = gl.getError();
            if (err !== gl.NO_ERROR) throw new Error('WebGL error: ' + err);
            result.textContent = 'layers ' + pose.views.length;
          }
          xr.requestAnimationFrame(tick);
        `,
        // Cylinder (0, 0, 0.5, 0.5) premultiplied over green quad (0, 1, 0, 1) -> (0, 0.5, 0.5) -> BT.709 I420: Y=100, U=143, V=65
        expectLeft: [100, 143, 65],
        expectRight: [100, 143, 65],
      },
    ];
    for (const tc of layerCases) {
      frame = undefined;
      acceptedCount = 0;
      await browser.page.goto(base, { waitUntil: 'domcontentloaded' });
      await browser.page.evaluate(script => {
        const button = document.querySelector('#start');
        button.onclick = async () => {
          try {
            await (new Function('return (async () => {' + script + '})()'))();
          } catch (error) {
            document.querySelector('#result').textContent = error.stack;
          }
        };
      }, tc.script);
      await browser.page.locator('#start').click();
      await browser.page.waitForFunction(() => document.querySelector('#result').textContent.startsWith('layers 2'), { timeout: 8000 });
      for (let i = 0; acceptedCount < 10 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(frame, 'No stereo frame accepted for ' + tc.name);
      assert.equal(frame.width, 1792);
      assert.equal(frame.height, 1068);
      assert.equal(frame.format, 'i420');
      const yPlaneSize = frame.width * frame.height;
      const uvPlaneSize = yPlaneSize / 4;
      const yRow = Math.floor(frame.height / 2);
      const uvRow = Math.floor(yRow / 2);
      const lx = Math.floor(frame.width / 4);
      const rx = Math.floor((frame.width * 3) / 4);
      const lY = frame.bytes[yRow * frame.width + lx];
      const rY = frame.bytes[yRow * frame.width + rx];
      const lU = frame.bytes[yPlaneSize + uvRow * (frame.width / 2) + Math.floor(lx / 2)];
      const rU = frame.bytes[yPlaneSize + uvRow * (frame.width / 2) + Math.floor(rx / 2)];
      const lV = frame.bytes[yPlaneSize + uvPlaneSize + uvRow * (frame.width / 2) + Math.floor(lx / 2)];
      const rV = frame.bytes[yPlaneSize + uvPlaneSize + uvRow * (frame.width / 2) + Math.floor(rx / 2)];
      assert.ok(Math.abs(lY - tc.expectLeft[0]) <= 3 && Math.abs(lU - tc.expectLeft[1]) <= 3 && Math.abs(lV - tc.expectLeft[2]) <= 3,
        `${tc.name} left I420 mismatch: got Y=${lY} U=${lU} V=${lV}, expected ${tc.expectLeft}`);
      assert.ok(Math.abs(rY - tc.expectRight[0]) <= 3 && Math.abs(rU - tc.expectRight[1]) <= 3 && Math.abs(rV - tc.expectRight[2]) <= 3,
        `${tc.name} right I420 mismatch: got Y=${rY} U=${rU} V=${rV}, expected ${tc.expectRight}`);
      await browser.page.evaluate(() => window.__xr?.end());
    }
    frame = undefined;
    acceptedCount = 0;
    await browser.page.goto(base + 'iframe', { waitUntil: 'load' });
    const blockedFrame = await (await browser.page.locator('#blocked').elementHandle()).contentFrame();
    const legacyFrame = await (await browser.page.locator('#legacy').elementHandle()).contentFrame();
    const gameFrame = await (await browser.page.locator('#game').elementHandle()).contentFrame();
    assert.equal(await gameFrame.evaluate(() => navigator.xr.isSessionSupported('immersive-vr')), true);
    await gameFrame.locator('#start').click();
    await gameFrame.waitForFunction(() => document.querySelector('#result').textContent.startsWith('2 stereo views'), { timeout: 8000 });
    for (let i = 0; acceptedCount < 10 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(frame, 'No stereo frame accepted from cross-origin xr-spatial-tracking iframe');
    await gameFrame.evaluate(() => window.__xr?.end());
    frame = undefined;
    acceptedCount = 0;
    assert.equal(await legacyFrame.evaluate(() => navigator.xr.isSessionSupported('immersive-vr')), true);
    await legacyFrame.locator('#start').click();
    await legacyFrame.waitForFunction(() => document.querySelector('#result').textContent.startsWith('2 stereo views'), { timeout: 8000 });
    for (let i = 0; acceptedCount < 10 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(frame, 'No stereo frame accepted from cross-origin legacy allow=xr iframe');
    await legacyFrame.evaluate(() => window.__xr?.end());
    assert.deepEqual(errors, []);
    assert.equal(await blockedFrame.evaluate(() => navigator.xr.isSessionSupported('immersive-vr').catch(e => e.name)), 'SecurityError');
    await browser.context.close();
    browser = undefined;

    frame = undefined;
    acceptedCount = 0;
    errors.length = 0;
    const videoProfile = await mkdtemp(join(tmpdir(), 'macrift-video-smoke-'));
    try {
      browser = await openChrome({ executablePath: await findChrome(), profile: videoProfile, bridgePath: resolve('app/generated/chrome-bridge.js'),
        url: siteURL(base + 'video'), rift, onStatus: text => console.log('Chrome status:', text), video: true, headless: true });
      browser.page.on('pageerror', error => errors.push(error.message));
      browser.page.on('console', message => {
        const text = message.text();
        if (message.type() === 'error' || text.startsWith('WebGL:') || text.startsWith('MacRiftVR WebXR:')) {
          errors.push(text);
        }
      });
      await browser.page.waitForFunction(() => document.getElementById('vid').readyState >= 2, { timeout: 8000 });
      await browser.page.locator('#toggle').click();
      await browser.page.locator('#watch').click();
      for (let i = 0; acceptedCount < 10 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(frame, 'No stereo frame accepted from MacRiftVR Video player');
      // Verify the in-headset HUD region below the flat screen contains non-black rendered UI pixels.
      let nonBlack = 0;
      for (let y = Math.floor(frame.height * 0.54); y < Math.floor(frame.height * 0.64); y += 2) {
        for (let x = Math.floor(frame.width * 0.1); x < Math.floor(frame.width * 0.45); x++) {
          if (frame.bytes[y * frame.width + x] > 40) nonBlack++;
        }
      }
      assert.ok(nonBlack > 10, 'Expected visible in-headset HUD pixels below the video screen');
      await browser.page.locator('#play').click({ timeout: 5000 });
      await browser.page.waitForFunction(() => document.getElementById('vid').paused === true, { timeout: 4000 });
      await browser.page.locator('#stop').click({ timeout: 5000 });
      assert.deepEqual(errors, []);
    } finally {
      await browser?.context.close();
      browser = undefined;
      await rm(videoProfile, { recursive: true, force: true });
    }
    const extensionProfile = await mkdtemp(join(tmpdir(), 'macrift-extension-smoke-'));
    const directory = resolve('app/generated/chrome-extension');
    let extensionBridge;
    let context;
    try {
      extensionBridge = await startExtensionBridge({
        directory, rift, available: () => true, canBegin: () => true, onStatus: () => {},
      });
      context = await chromium.launchPersistentContext(extensionProfile, {
        executablePath: await findChrome(), headless: true, chromiumSandbox: true,
        ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
      });
      const cdp = await context.browser().newBrowserCDPSession();
      const { id } = await cdp.send('Extensions.loadUnpacked', { path: directory });
      const page = context.pages()[0];
      // The loopback host is already granted. Use the actual popup to register both scripts.
      await page.goto(base + 'strict');
      async function changeSiteAccess(label) {
        const popup = await context.newPage();
        await popup.addInitScript(expectedUrl => {
          if (!chrome.tabs) return;
          const query = chrome.tabs.query;
          chrome.tabs.query = async () => (await query({})).filter(tab => tab.url === expectedUrl);
        }, page.url());
        await popup.goto('chrome-extension://' + id + '/popup.html');
        await popup.getByRole('button', { name: label }).click({ timeout: 5000 });
        if (!popup.isClosed()) await popup.waitForEvent('close', { timeout: 5000 });
      }
      await changeSiteAccess('Enable Rift on this site');
      await page.waitForFunction(async () => await navigator.xr?.isSessionSupported('immersive-vr'), undefined, { timeout: 10000 });
      frame = undefined;
      acceptedCount = 0;
      await page.locator('#start').click();
      await page.waitForFunction(() => document.querySelector('#result').textContent.startsWith('2 stereo views'), undefined, { timeout: 8000 });
      for (let i = 0; acceptedCount < 10 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(acceptedCount >= 10, 'The Chrome extension did not deliver frames under strict CSP');
      assert.equal(frame.format, 'i420');
      assert.equal(frame.width, 1792);
      assert.equal(frame.height, 1068);
      const center = 534 * frame.width;
      assert.ok(Math.abs(frame.bytes[center + 448] - 54) <= 2);
      assert.ok(Math.abs(frame.bytes[center + 1344] - 182) <= 2);
      await page.goto(base + 'video');
      await page.locator('#toggle').click({ timeout: 5000 });
      await page.locator('#watch').click();
      const videoStart = acceptedCount;
      for (let i = 0; acceptedCount - videoStart < 10 && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(acceptedCount - videoStart >= 10, 'The extension did not deliver video frames');
      await changeSiteAccess('Disable Rift on this site');
      await page.waitForFunction(() => !document.getElementById('macriftvr-video'), undefined, { timeout: 5000 });
      assert.equal(extensionBridge.presenting, false);
      console.log('PASS: The Chrome extension presented WebXR under strict CSP, rendered video, and ended the session when disabled.');
    } finally {
      await context?.close();
      await extensionBridge?.close();
      await rm(extensionProfile, { recursive: true, force: true });
    }
    console.log('PASS: Chrome WebXR projected distinct left and right eye frames (WebGL 2, WebGL 1, cross-origin iframe, and Video HUD) through the simulated CV1 service.');
  } finally {
    await browser?.context.close();
    await rift.stop();
    local.close();
    embed.close();
    await rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
