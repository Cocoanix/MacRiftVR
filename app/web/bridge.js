import { P_SESSION, P_WEBGL_BINDING, XRDevice, XRHostInputMode, XRWebGLLayer, oculusTouchV2 } from 'iwer/lib/host.js';
import { installVideoPlayer } from './video.js';

import { framePacket } from './frame-packet.js';
import {
  allocateLayerTexture,
  clearLayerTexture,
  createLayerCompositor,
  isWebGL,
  isWebGL1,
  resolveTextureFormat,
} from './layers.js';

function upgradeLegacyXrIframe(node) {
  if (!(node instanceof HTMLIFrameElement)) return;
  const allow = node.getAttribute('allow');
  if (!allow || !/(?:^|[;\s])xr(?=$|[;\s])/i.test(allow) || /\bxr-spatial-tracking\b/i.test(allow)) return;
  node.setAttribute('allow', allow + '; xr-spatial-tracking');
  const parent = node.parentNode;
  if (parent && node.isConnected) {
    const next = node.nextSibling;
    node.remove();
    parent.insertBefore(node, next);
  }
}

function observeLegacyXrIframes() {
  for (const frame of document.querySelectorAll('iframe')) upgradeLegacyXrIframe(frame);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') {
        upgradeLegacyXrIframe(record.target);
        continue;
      }
      for (const added of record.addedNodes) {
        if (added instanceof HTMLIFrameElement) {
          upgradeLegacyXrIframe(added);
        } else if (added instanceof Element) {
          for (const nested of added.querySelectorAll('iframe')) upgradeLegacyXrIframe(nested);
        }
      }
    }
  });
  observer.observe(document.documentElement || document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['allow'],
  });
}

export function installBridge(makeTransport, { origin, video, localMedia } = {}) {
  const isTop = window === window.top;
  if (!window.isSecureContext || !['https:', 'http:', 'file:'].includes(location.protocol)) return;
  if (isTop ? origin && location.origin !== origin
    : document.featurePolicy?.allowsFeature('xr-spatial-tracking') === false) return;
  install(makeTransport());
  if (isTop) observeLegacyXrIframes();
  if (isTop && video) {
    const initVideo = () => installVideoPlayer({ auto: video === 'auto', localMedia });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initVideo, { once: true });
    } else {
      initVideo();
    }
  }
}

export function createTransport(fallback, port, token) {
  let rpcWs;
  let frameWs;
  let wsFailed = !port;
  let nextId = 1;
  let nextSeq = 1;
  let frameBuf = new Uint8Array(0);
  const rpcPending = new Map();
  const framePending = new Map();

  function failAll(map, value) {
    for (const resolve of map.values()) resolve(value);
    map.clear();
  }

  function openSocket(existing, onMessage, pending) {
    if (wsFailed) return null;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) return existing;
    try {
      const sock = new WebSocket('ws://127.0.0.1:' + port + '/' + token);
      sock.binaryType = 'arraybuffer';
      sock.onmessage = onMessage;
      sock.onerror = () => {
        wsFailed = true;
        failAll(pending, false);
      };
      sock.onclose = () => failAll(pending, false);
      return sock;
    } catch {
      wsFailed = true;
      return null;
    }
  }

  function ensureRpc() {
    rpcWs = openSocket(rpcWs, event => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data);
        const resolve = rpcPending.get(msg.id);
        if (resolve) {
          rpcPending.delete(msg.id);
          resolve(msg.result);
        }
      } catch {}
    }, rpcPending);
    return rpcWs;
  }

  function ensureFrame() {
    frameWs = openSocket(frameWs, event => {
      if (!(event.data instanceof ArrayBuffer) || event.data.byteLength < 5) return;
      const view = new DataView(event.data);
      const seq = view.getUint32(0, true);
      const resolve = framePending.get(seq);
      if (resolve) {
        framePending.delete(seq);
        resolve(Boolean(view.getUint8(4)));
      }
    }, framePending);
    return frameWs;
  }

  ensureRpc();
  ensureFrame();

  return {
    async call(action, data) {
      const sock = ensureRpc();
      if (sock && sock.readyState === WebSocket.OPEN) {
        const id = nextId++;
        return new Promise(resolve => {
          rpcPending.set(id, resolve);
          sock.send(JSON.stringify({ id, action, data }));
        });
      }
      return fallback(token, action, data);
    },
    async frame(sample, width, height, format, bytes) {
      const sock = ensureFrame();
      if (sock && sock.readyState === WebSocket.OPEN) {
        const seq = nextSeq++;
        frameBuf = framePacket(seq, sample, width, height, format, bytes, frameBuf);
        return new Promise(resolve => {
          framePending.set(seq, resolve);
          sock.send(frameBuf);
        });
      }
      return fallback(token, 'frame', {
        sample, width, height, format, data: bytes.toBase64(),
      });
    },
  };
}

// IWER's host XRWebGLLayer allocates depth storage using WebGL 2 formats, so map them on WebGL 1 contexts.
function compatibleLayer(Base) {
  const depth24 = 0x81a6;
  const depth24Stencil8 = 0x88f0;
  return class XRWebGLLayer extends Base {
    constructor(session, context, layerInit) {
      if (!isWebGL1(context)) {
        super(session, context, layerInit);
        return;
      }
      const hasOwn = Object.prototype.hasOwnProperty.call(context, 'renderbufferStorage');
      const original = context.renderbufferStorage;
      context.renderbufferStorage = function renderbufferStorage(target, internalformat, width, height) {
        if (internalformat === depth24) internalformat = context.DEPTH_COMPONENT16;
        else if (internalformat === depth24Stencil8) internalformat = context.DEPTH_STENCIL;
        return original.call(this, target, internalformat, width, height);
      };
      try {
        super(session, context, layerInit);
      } finally {
        if (hasOwn) context.renderbufferStorage = original;
        else delete context.renderbufferStorage;
      }
    }
  };
}

function compatibleBinding(Base, onBinding) {
  return class XRWebGLBinding extends Base {
    constructor(session, context) {
      if (!isWebGL(context)) {
        throw new TypeError('XRWebGLBinding requires a WebGLRenderingContext or WebGL2RenderingContext.');
      }
      super(session, context);
      onBinding(session, context);
    }
    createProjectionLayer(init) {
      if (init?.textureType === 'texture-array' && isWebGL1(this[P_WEBGL_BINDING].context)) {
        throw new TypeError("XRTextureType 'texture-array' requires a WebGL 2 context.");
      }
      return super.createProjectionLayer(init);
    }
    createQuadLayer(init) {
      if (init?.textureType === 'texture-array' && isWebGL1(this[P_WEBGL_BINDING].context)) {
        throw new TypeError("XRTextureType 'texture-array' requires a WebGL 2 context.");
      }
      return super.createQuadLayer(init);
    }
    createCylinderLayer(init) {
      if (init?.textureType === 'texture-array' && isWebGL1(this[P_WEBGL_BINDING].context)) {
        throw new TypeError("XRTextureType 'texture-array' requires a WebGL 2 context.");
      }
      return super.createCylinderLayer(init);
    }
  };
}

const packVertexSource = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Packs a bottom-up RGBA WebGL texture into a top-down full-range BT.709 I420 frame
// inside a (W/4) x (H*1.5) RGBA framebuffer so readPixels and IPC transfer 37.5% of RGBA bytes.
const packFragmentSource = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uSize;

float luma(vec2 p) {
  vec3 c = texture2D(uTex, vec2((p.x + 0.5) / uSize.x, 1.0 - (p.y + 0.5) / uSize.y)).rgb;
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float chroma(vec2 uvp, float isV) {
  vec3 c = texture2D(uTex, vec2((uvp.x * 2.0 + 1.0) / uSize.x, 1.0 - (uvp.y * 2.0 + 1.0) / uSize.y)).rgb;
  vec3 coeffs = mix(
    vec3(-0.114572106, -0.385427894, 0.5),
    vec3(0.5, -0.454152908, -0.045847092),
    isV
  );
  return (128.0 + dot(c, coeffs) * 254.0) / 255.0;
}

void main() {
  vec2 fc = floor(gl_FragCoord.xy);
  float tx = fc.x;
  float ty = fc.y;
  if (ty < uSize.y) {
    float x0 = tx * 4.0;
    gl_FragColor = vec4(
      luma(vec2(x0, ty)),
      luma(vec2(x0 + 1.0, ty)),
      luma(vec2(x0 + 2.0, ty)),
      luma(vec2(x0 + 3.0, ty))
    );
    return;
  }
  float quarterH = uSize.y * 0.25;
  float isV = step(uSize.y + quarterH, ty);
  float planeRow = ty - uSize.y - isV * quarterH;
  float halfW = uSize.x * 0.125;
  float secondRow = step(halfW, tx);
  float uy = planeRow * 2.0 + secondRow;
  float ux = (tx - secondRow * halfW) * 4.0;
  gl_FragColor = vec4(
    chroma(vec2(ux, uy), isV),
    chroma(vec2(ux + 1.0, uy), isV),
    chroma(vec2(ux + 2.0, uy), isV),
    chroma(vec2(ux + 3.0, uy), isV)
  );
}`;

function createPacker(gl, width, height) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  const quad = gl.createBuffer();
  const fbo = gl.createFramebuffer();
  const outTex = gl.createTexture();
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const vaoExt = isWebGL2 ? null : gl.getExtension('OES_vertex_array_object');
  const vao = isWebGL2 ? gl.createVertexArray() : vaoExt ? vaoExt.createVertexArrayOES() : null;

  const dispose = () => {
    if (gl.isContextLost()) return;
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(program);
    gl.deleteBuffer(quad);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(outTex);
    if (vao) {
      if (isWebGL2) gl.deleteVertexArray(vao);
      else vaoExt?.deleteVertexArrayOES(vao);
    }
  };

  try {
    gl.shaderSource(vs, packVertexSource);
    gl.compileShader(vs);
    gl.shaderSource(fs, packFragmentSource);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS) || !gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      dispose();
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'aPos');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      dispose();
      return null;
    }
    const packWidth = width / 4;
    const packHeight = (height * 3) / 2;

    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const prevBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const prevVao = isWebGL2
      ? gl.getParameter(gl.VERTEX_ARRAY_BINDING)
      : vaoExt ? gl.getParameter(vaoExt.VERTEX_ARRAY_BINDING_OES) : null;

    if (vao) {
      if (isWebGL2) gl.bindVertexArray(vao);
      else vaoExt.bindVertexArrayOES(vao);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    if (vao) {
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      if (isWebGL2) gl.bindVertexArray(prevVao);
      else vaoExt.bindVertexArrayOES(prevVao);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf);

    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, packWidth, packHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    if (!complete) {
      dispose();
      return null;
    }

    const uTex = gl.getUniformLocation(program, 'uTex');
    const uSize = gl.getUniformLocation(program, 'uSize');
    const pixels = new Uint8Array(packWidth * packHeight * 4);

    return {
      gl,
      width,
      height,
      dispose,
      read(sourceTexture) {
        const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);
        const prevDrawFbo = gl.getParameter(isWebGL2 ? gl.DRAW_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
        const prevReadFbo = isWebGL2 ? gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) : prevDrawFbo;
        const prevViewport = gl.getParameter(gl.VIEWPORT);
        const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
        const prevBlend = gl.isEnabled(gl.BLEND);
        const prevCull = gl.isEnabled(gl.CULL_FACE);
        const prevDepth = gl.isEnabled(gl.DEPTH_TEST);
        const prevStencil = gl.isEnabled(gl.STENCIL_TEST);
        const prevDither = gl.isEnabled(gl.DITHER);
        const prevDiscard = isWebGL2 ? gl.isEnabled(gl.RASTERIZER_DISCARD) : false;
        const prevMask = gl.getParameter(gl.COLOR_WRITEMASK);
        const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
        gl.activeTexture(gl.TEXTURE0);
        const prevTex0 = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const prevPack = isWebGL2 ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) : null;
        const packKeys = isWebGL2
          ? [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS]
          : [gl.PACK_ALIGNMENT];
        const prevPackVals = packKeys.map(k => gl.getParameter(k));
        const savedVao = vao
          ? (isWebGL2 ? gl.getParameter(gl.VERTEX_ARRAY_BINDING) : gl.getParameter(vaoExt.VERTEX_ARRAY_BINDING_OES))
          : null;
        const savedBuf = !vao ? gl.getParameter(gl.ARRAY_BUFFER_BINDING) : null;
        const savedAttrEnabled = !vao ? gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_ENABLED) : null;
        const savedAttrSize = !vao ? gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_SIZE) : null;
        const savedAttrType = !vao ? gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_TYPE) : null;
        const savedAttrNorm = !vao ? gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_NORMALIZED) : null;
        const savedAttrStride = !vao ? gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_STRIDE) : null;
        const savedAttrBuf = !vao ? gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) : null;
        const savedAttrOffset = !vao ? gl.getVertexAttribOffset(0, gl.VERTEX_ATTRIB_ARRAY_POINTER) : 0;

        try {
          if (isWebGL2) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            if (prevDiscard) gl.disable(gl.RASTERIZER_DISCARD);
          } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          }
          if (prevScissor) gl.disable(gl.SCISSOR_TEST);
          if (prevBlend) gl.disable(gl.BLEND);
          if (prevCull) gl.disable(gl.CULL_FACE);
          if (prevDepth) gl.disable(gl.DEPTH_TEST);
          if (prevStencil) gl.disable(gl.STENCIL_TEST);
          if (prevDither) gl.disable(gl.DITHER);
          gl.colorMask(true, true, true, true);
          gl.viewport(0, 0, packWidth, packHeight);

          gl.useProgram(program);
          gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
          gl.uniform1i(uTex, 0);
          gl.uniform2f(uSize, width, height);

          if (vao) {
            if (isWebGL2) gl.bindVertexArray(vao);
            else vaoExt.bindVertexArrayOES(vao);
          } else {
            gl.bindBuffer(gl.ARRAY_BUFFER, quad);
            gl.enableVertexAttribArray(0);
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          }
          gl.drawArrays(gl.TRIANGLES, 0, 6);

          packKeys.forEach((k, i) => gl.pixelStorei(k, i === 0 ? 1 : 0));
          gl.readPixels(0, 0, packWidth, packHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels;
        } finally {
          packKeys.forEach((k, i) => gl.pixelStorei(k, prevPackVals[i]));
          if (isWebGL2) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
          if (vao) {
            if (isWebGL2) gl.bindVertexArray(savedVao);
            else vaoExt.bindVertexArrayOES(savedVao);
          } else {
            if (savedAttrBuf) {
              gl.bindBuffer(gl.ARRAY_BUFFER, savedAttrBuf);
              gl.vertexAttribPointer(0, savedAttrSize || 4, savedAttrType || gl.FLOAT, Boolean(savedAttrNorm), savedAttrStride || 0, savedAttrOffset || 0);
            }
            if (!savedAttrEnabled) gl.disableVertexAttribArray(0);
            gl.bindBuffer(gl.ARRAY_BUFFER, savedBuf);
          }
          gl.bindTexture(gl.TEXTURE_2D, prevTex0);
          gl.activeTexture(prevActive);
          gl.colorMask(prevMask[0], prevMask[1], prevMask[2], prevMask[3]);
          if (prevDither) gl.enable(gl.DITHER);
          if (prevStencil) gl.enable(gl.STENCIL_TEST);
          if (prevDepth) gl.enable(gl.DEPTH_TEST);
          if (prevCull) gl.enable(gl.CULL_FACE);
          if (prevBlend) gl.enable(gl.BLEND);
          if (prevScissor) gl.enable(gl.SCISSOR_TEST);
          if (isWebGL2 && prevDiscard) gl.enable(gl.RASTERIZER_DISCARD);
          gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
          gl.useProgram(prevProgram);
          if (isWebGL2) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevDrawFbo);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevReadFbo);
          } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, prevDrawFbo);
          }
        }
      },
    };
  } catch {
    dispose();
    return null;
  }
}

function install(transport) {
  const panelRate = 90;
  const webRate = 90;
  const framePeriod = 1000 / webRate;
  let session;
  let layer;
  let texture;
  let packer;
  let bindingGl;
  let projectionSpec;
  let projectionTex;
  let scratchFbo;
  let compositor;
  const contentLayers = new Map();
  let nextLayerId = 1;
  let currentViews;
  let capturedFrame;
  let timer;
  let pixels;
  let frameGeneration = 0;
  let failedFrames = 0;
  let inFlight = 0;
  let localHeight;
  let playArea;
  const controllerConfig = { ...oculusTouchV2, profileId: 'oculus-touch', fallbackProfileIds: ['generic-trigger-squeeze-thumbstick'] };

  function cancelTick() {
    clearTimeout(timer);
    timer = undefined;
  }

  function ensureScratchFbo(gl) {
    if (!scratchFbo) scratchFbo = gl.createFramebuffer();
    return scratchFbo;
  }

  function reset() {
    frameGeneration++;
    cancelTick();
    if (packer) packer.dispose();
    if (compositor) compositor.dispose();
    if (scratchFbo && bindingGl && !bindingGl.isContextLost()) bindingGl.deleteFramebuffer(scratchFbo);
    if (projectionTex && !projectionTex.gl.isContextLost()) projectionTex.gl.deleteTexture(projectionTex.texture);
    for (const info of contentLayers.values()) {
      if (!info.gl.isContextLost()) info.gl.deleteTexture(info.texture);
    }
    contentLayers.clear();
    if (texture && layer && !layer.context.isContextLost()) layer.context.deleteTexture(texture);
    packer = compositor = scratchFbo = projectionTex = projectionSpec = bindingGl = undefined;
    texture = layer = session = pixels = currentViews = capturedFrame = undefined;
    nextLayerId = 1;
    failedFrames = 0;
    inFlight = 0;
    localHeight = playArea = undefined;
    void transport.call('end').catch(() => {});
  }
  window.addEventListener('pagehide', () => {
    if (session) void session.end().catch(() => reset());
  });

  const device = new XRDevice({
    name: 'Oculus Rift CV1',
    controllerConfig,
    supportedSessionModes: ['inline', 'immersive-vr'],
    supportedFeatures: ['viewer', 'local', 'local-floor', 'bounded-floor', 'layers'],
    supportedFrameRates: [45, webRate],
    internalNominalFrameRate: webRate,
    isSystemKeyboardSupported: false,
    environmentBlendModes: { 'immersive-vr': 'opaque', inline: 'opaque' },
    interactionMode: 'world-space',
    userAgent: navigator.userAgent,
  }, {
    stereoEnabled: true,
    host: {
      beginSwapchain({ scale, layer: contentLayer, arraySize, width, height, format, textureType }) {
        if (contentLayer) {
          if (!bindingGl || !isWebGL(bindingGl)) return null;
          const info = allocateLayerTexture(bindingGl, width, height, arraySize, textureType, format);
          if (!info) return null;
          const id = nextLayerId++;
          contentLayers.set(id, info);
          return { id, width, height, arraySize };
        }
        if (bindingGl && format && !resolveTextureFormat(bindingGl, format)) return null;
        const factor = Math.min(1.2, Math.max(0.5, Number.isFinite(scale) ? scale : 1));
        const layers = arraySize === 2 ? 2 : 1;
        const eyeW = Math.max(4, Math.round((896 * factor) / 4) * 4);
        const outW = layers === 2 ? eyeW : eyeW * 2;
        const outH = Math.max(4, Math.round((1068 * factor) / 4) * 4);
        projectionSpec = {
          width: outW,
          height: outH,
          arraySize: layers,
          format,
          textureType: layers === 2 ? 'texture-array' : 'texture',
        };
        return {
          width: outW,
          height: outH,
          arraySize: layers,
          rate: webRate,
          hasStage: Boolean(playArea?.width),
          stageWidth: playArea?.width,
          stageDepth: playArea?.depth,
        };
      },
      wrapTexture() { return texture; },
      getOpaqueColorTexture() {
        if (projectionTex) return projectionTex.texture;
        if (!bindingGl || !projectionSpec) return null;
        projectionTex = allocateLayerTexture(
          bindingGl,
          projectionSpec.width,
          projectionSpec.height,
          projectionSpec.arraySize,
          projectionSpec.textureType,
          projectionSpec.format,
        );
        return projectionTex?.texture ?? null;
      },
      getLayerColorTexture(id) {
        return contentLayers.get(id)?.texture ?? null;
      },
      releaseSwapchain(id) {
        const info = contentLayers.get(id);
        if (!info) return;
        if (!info.gl.isContextLost()) info.gl.deleteTexture(info.texture);
        contentLayers.delete(id);
      },
      submitLayers(entries) {
        capturedFrame = null;
        if (!entries.length || !entries.some(entry => entry.listed)) return;
        if (!projectionTex && entries.every(entry => !entry.listed || entry.kind === 'projection')) return;
        const gl = bindingGl;
        if (!gl || gl.isContextLost()) return;
        const singleProj = entries.length === 1 &&
          entries[0].kind === 'projection' &&
          entries[0].listed &&
          entries[0].located &&
          projectionTex &&
          projectionTex.textureType === 'texture' &&
          !projectionTex.isSrgb;
        if (singleProj) {
          capturedFrame = captureOutput(gl, ensureScratchFbo(gl), projectionTex.texture, projectionTex.width, projectionTex.height, true);
          return;
        }
        const outW = projectionSpec
          ? (projectionSpec.textureType === 'texture-array' ? projectionSpec.width * 2 : projectionSpec.width)
          : 1792;
        const outH = projectionSpec ? projectionSpec.height : 1068;
        if (!compositor || compositor.width !== outW || compositor.height !== outH) {
          if (compositor) compositor.dispose();
          compositor = createLayerCompositor(gl, outW, outH);
        }
        if (!compositor) return;
        const outTex = compositor.composite(
          entries,
          currentViews,
          entry => (entry.kind === 'projection' ? projectionTex : contentLayers.get(entry.id)),
        );
        capturedFrame = captureOutput(gl, compositor.fbo, outTex, outW, outH, false);
      },
      endSession: reset,
    },
  });
  const input = device.enableHostInput({
    leftMenuButton: false,
    onHaptic: (hand, intensity, duration) => transport.call('haptic', { hand, intensity, duration }).catch(() => false),
  });
  device.installRuntime({ forceInstall: true });
  globalThis.XRWebGLLayer = compatibleLayer(XRWebGLLayer);
  globalThis.XRWebGLBinding = compatibleBinding(globalThis.XRWebGLBinding, (_xrSession, context) => {
    bindingGl = context;
  });
  const request = navigator.xr.requestSession.bind(navigator.xr);
  const supported = navigator.xr.isSessionSupported.bind(navigator.xr);
  navigator.xr.isSessionSupported = async mode => {
    if (mode === 'immersive-vr') return Boolean(await transport.call('ready').catch(() => false));
    return supported(mode);
  };
  navigator.xr.requestSession = async (mode, options) => {
    if (mode !== 'immersive-vr') return request(mode, options);
    if (!navigator.userActivation.isActive) throw new DOMException('Use the page’s Enter VR button.', 'SecurityError');
    if (session) throw new DOMException('A MacRiftVR session is already running.', 'InvalidStateError');
    playArea = await transport.call('begin').catch(() => false);
    if (!playArea) {
      throw new DOMException('Connect and start the Rift in MacRiftVR first.', 'NotSupportedError');
    }
    try {
      if (!playArea.width) {
        if (options?.requiredFeatures?.includes('bounded-floor')) {
          throw new DOMException('Capture a measured play area in MacRiftVR first.', 'NotSupportedError');
        }
        options = { ...options, optionalFeatures: options?.optionalFeatures?.filter(feature => feature !== 'bounded-floor') };
      }
      session = await request(mode, options);
      const generation = ++frameGeneration;
      nextFrame = performance.now();
      schedule(generation, 0);
      return session;
    } catch (error) {
      reset();
      throw error;
    }
  };

  function schedule(generation, delayMs = 0) {
    cancelTick();
    timer = setTimeout(() => { void render(generation); }, Math.max(3, Math.floor(delayMs)));
  }

  function updateController(target, source) {
    const valid = Boolean(source?.flags & 2);
    target.mode = valid ? XRHostInputMode.Controller : XRHostInputMode.None;
    target.gripValid = target.targetRayValid = valid;
    if (!valid) return;
    target.grip.set(source.grip);
    target.targetRay.set(source.aim);
    target.axes.set([0, 0, ...source.axes]);
    // WebXR xr-standard layout: trigger, squeeze, touchpad slot, stick, A/X, B/Y, thumbrest.
    const masks = [16, 32, 0, 64, 1, 2, 128];
    masks.forEach((mask, index) => {
      target.buttonPressed[index] = Number(Boolean(source.buttons & mask));
      target.buttonTouched[index] = Number(Boolean(source.touches & mask));
      target.buttonValues[index] = index === 0 ? source.trigger : index === 1 ? source.squeeze : target.buttonPressed[index];
    });
  }

  function ensurePacker(gl, width, height) {
    if (width % 8 !== 0 || height % 4 !== 0) return null;
    if (!packer || packer.gl !== gl || packer.width !== width || packer.height !== height) {
      if (packer) packer.dispose();
      packer = createPacker(gl, width, height);
    }
    return packer;
  }

  function captureOutput(gl, fbo, tex, width, height, attachTex) {
    const activePacker = ensurePacker(gl, width, height);
    if (activePacker) {
      return { width, height, format: 'i420', bytes: activePacker.read(tex) };
    }
    const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    const target = webgl2 ? gl.READ_FRAMEBUFFER : gl.FRAMEBUFFER;
    const saved = gl.getParameter(webgl2 ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
    const pack = webgl2 ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) : null;
    const settings = webgl2
      ? [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS]
      : [gl.PACK_ALIGNMENT];
    const previous = settings.map(key => gl.getParameter(key));
    try {
      gl.bindFramebuffer(target, fbo);
      if (attachTex) {
        gl.framebufferTexture2D(target, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      }
      if (webgl2) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      settings.forEach((key, index) => gl.pixelStorei(key, index === 0 ? 1 : 0));
      const size = width * height * 4;
      if (pixels?.length !== size) pixels = new Uint8Array(size);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { width, height, format: 'rgba', bytes: pixels };
    } finally {
      settings.forEach((key, index) => gl.pixelStorei(key, previous[index]));
      if (webgl2) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.bindFramebuffer(target, saved);
    }
  }

  let nextFrame = 0;
  async function render(generation) {
    if (!session || generation !== frameGeneration) return;
    const waitMs = nextFrame - performance.now();
    if (waitMs > 1.5) {
      schedule(generation, waitMs);
      return;
    }
    if (inFlight >= 1) {
      schedule(generation, 2);
      return;
    }
    try {
      const state = await transport.call('pose');
      if (!session || generation !== frameGeneration) return;
      if (!state?.ready) throw new Error('The headset stopped tracking.');
      const renderState = session[P_SESSION].pendingRenderState ?? session.renderState;
      const current = renderState.baseLayer;
      const hasLayers = !current && Boolean(renderState.layers?.length);
      if (current && !(current instanceof XRWebGLLayer)) {
        throw new Error('This page needs an unsupported WebXR layer.');
      }
      if (current && current !== layer) {
        if (packer) packer.dispose();
        if (texture && layer && !layer.context.isContextLost()) layer.context.deleteTexture(texture);
        layer = current;
        const gl = layer.context;
        if (!isWebGL(gl)) throw new Error('This page needs a WebGL context for MacRiftVR.');
        texture = gl.createTexture();
        const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, layer.framebufferWidth, layer.framebufferHeight, 0,
          gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, previous);
        packer = ensurePacker(gl, layer.framebufferWidth, layer.framebufferHeight);
      }
      if (hasLayers && projectionTex && !projectionTex.gl.isContextLost()) {
        clearLayerTexture(projectionTex.gl, ensureScratchFbo(projectionTex.gl), projectionTex);
      }
      updateController(input.left, state.controllers[0]);
      updateController(input.right, state.controllers[1]);
      localHeight ??= state.head[1];
      currentViews = state.views;
      capturedFrame = null;
      device.runHostFrame({
        predictedDisplayTime: performance.now() + 1000 / panelRate,
        shouldRender: Boolean(current || hasLayers), viewCount: 2, views: state.views,
        localPose: [0, localHeight, 0, 0, 0, 0, 1], baseIsStage: true,
        colorTexture: 1, frameRate: webRate,
      });
      const captured = current
        ? captureOutput(current.context, current.framebuffer, texture, current.framebufferWidth, current.framebufferHeight, false)
        : capturedFrame;
      capturedFrame = null;
      if (captured && generation === frameGeneration) {
        inFlight++;
        void transport.frame(state.sample, captured.width, captured.height, captured.format, captured.bytes)
          .then(accepted => {
            inFlight = Math.max(0, inFlight - 1);
            if (generation !== frameGeneration) return;
            if (accepted) {
              failedFrames = 0;
            } else if (++failedFrames >= 15) {
              console.warn('MacRiftVR WebXR:', 'The headset stopped accepting browser frames.');
              void session?.end().catch(() => reset());
            }
          })
          .catch(() => { inFlight = Math.max(0, inFlight - 1); });
      }
    } catch (error) {
      if (generation === frameGeneration) {
        console.warn('MacRiftVR WebXR:', error.message);
        await session?.end().catch(() => reset());
      }
    }
    const now = performance.now();
    nextFrame = nextFrame < now - framePeriod * 2 ? now + framePeriod : nextFrame + framePeriod;
    if (session && generation === frameGeneration) schedule(generation, Math.max(0, nextFrame - now));
  }
}
