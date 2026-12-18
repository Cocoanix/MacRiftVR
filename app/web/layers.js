// WebXR Layers texture allocation, clear, and WebGL compositing for MacRiftVR.

const GL_RGBA = 0x1908;
const GL_RGB = 0x1907;
const GL_RGBA8 = 0x8058;
const GL_RGB8 = 0x8051;
const GL_SRGB8_ALPHA8 = 0x8c43;
const GL_RGBA16F = 0x881a;

const ZERO = new Float32Array(4);
const OPAQUE_BLACK = new Float32Array([0, 0, 0, 1]);

export function isWebGL1(gl) {
  return typeof WebGLRenderingContext !== 'undefined' && gl instanceof WebGLRenderingContext &&
    (typeof WebGL2RenderingContext === 'undefined' || !(gl instanceof WebGL2RenderingContext));
}

export function isWebGL2(gl) {
  return typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
}

export function isWebGL(gl) {
  return isWebGL2(gl) || isWebGL1(gl);
}

export function resolveTextureFormat(gl, colorFormat) {
  const format = colorFormat || GL_RGBA8;
  if (isWebGL2(gl)) {
    if (format === GL_RGBA8 || format === GL_RGBA) {
      return { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, isSrgb: false };
    }
    if (format === GL_SRGB8_ALPHA8) {
      return { internalFormat: gl.SRGB8_ALPHA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, isSrgb: true };
    }
    if (format === GL_RGB8 || format === GL_RGB) {
      return { internalFormat: gl.RGB8, format: gl.RGB, type: gl.UNSIGNED_BYTE, isSrgb: false };
    }
    if (format === GL_RGBA16F && (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) {
      return { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT, isSrgb: false };
    }
    return null;
  }
  if (format === GL_RGBA8 || format === GL_RGBA) {
    return { internalFormat: gl.RGBA, format: gl.RGBA, type: gl.UNSIGNED_BYTE, isSrgb: false };
  }
  if (format === GL_RGB8 || format === GL_RGB) {
    return { internalFormat: gl.RGB, format: gl.RGB, type: gl.UNSIGNED_BYTE, isSrgb: false };
  }
  return null;
}

export function allocateLayerTexture(gl, width, height, arraySize, textureType, colorFormat) {
  const spec = resolveTextureFormat(gl, colorFormat);
  if (!spec) return null;
  const arrayed = textureType === 'texture-array';
  if (arrayed && !isWebGL2(gl)) return null;

  const target = arrayed ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
  const bindingKey = arrayed ? gl.TEXTURE_BINDING_2D_ARRAY : gl.TEXTURE_BINDING_2D;
  const prevTex = gl.getParameter(bindingKey);
  const texture = gl.createTexture();
  gl.bindTexture(target, texture);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (arrayed) {
    gl.texImage3D(target, 0, spec.internalFormat, width, height, arraySize, 0, spec.format, spec.type, null);
  } else {
    gl.texImage2D(target, 0, spec.internalFormat, width, height, 0, spec.format, spec.type, null);
  }
  gl.bindTexture(target, prevTex);

  return {
    gl,
    texture,
    target,
    textureType: arrayed ? 'texture-array' : 'texture',
    width,
    height,
    arraySize,
    isSrgb: spec.isSrgb,
  };
}

export function clearLayerTexture(gl, fbo, layerTex) {
  const webgl2 = isWebGL2(gl);
  const target = webgl2 ? gl.DRAW_FRAMEBUFFER : gl.FRAMEBUFFER;
  const prevFbo = gl.getParameter(webgl2 ? gl.DRAW_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
  const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
  const prevMask = gl.getParameter(gl.COLOR_WRITEMASK);
  const prevClear = webgl2 ? null : gl.getParameter(gl.COLOR_CLEAR_VALUE);

  try {
    gl.bindFramebuffer(target, fbo);
    if (prevScissor) gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    if (prevClear) gl.clearColor(0, 0, 0, 0);

    const arrayed = layerTex.textureType === 'texture-array';
    for (let i = 0; i < layerTex.arraySize; i++) {
      if (arrayed) {
        gl.framebufferTextureLayer(target, gl.COLOR_ATTACHMENT0, layerTex.texture, 0, i);
      } else {
        gl.framebufferTexture2D(target, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layerTex.texture, 0);
      }
      if (prevClear) {
        gl.clear(gl.COLOR_BUFFER_BIT);
      } else {
        gl.clearBufferfv(gl.COLOR, 0, ZERO);
      }
    }
  } finally {
    if (prevClear) gl.clearColor(prevClear[0], prevClear[1], prevClear[2], prevClear[3]);
    gl.colorMask(prevMask[0], prevMask[1], prevMask[2], prevMask[3]);
    if (prevScissor) gl.enable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(target, prevFbo);
  }
}

function poseMatrix(out, src, offset) {
  let qx = src[offset + 3];
  let qy = src[offset + 4];
  let qz = src[offset + 5];
  let qw = src[offset + 6];
  let len = qx * qx + qy * qy + qz * qz + qw * qw;
  if (len > 0 && Math.abs(len - 1) > 1e-6) {
    len = 1 / Math.sqrt(len);
    qx *= len;
    qy *= len;
    qz *= len;
    qw *= len;
  } else if (len === 0) {
    qw = 1;
  }
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  out[0] = 1 - (yy + zz);
  out[1] = xy + wz;
  out[2] = xz - wy;
  out[3] = 0;
  out[4] = xy - wz;
  out[5] = 1 - (xx + zz);
  out[6] = yz + wx;
  out[7] = 0;
  out[8] = xz + wy;
  out[9] = yz - wx;
  out[10] = 1 - (xx + yy);
  out[11] = 0;
  out[12] = src[offset];
  out[13] = src[offset + 1];
  out[14] = src[offset + 2];
  out[15] = 1;
}

function invertRigid(out, m) {
  const r00 = m[0], r01 = m[4], r02 = m[8];
  const r10 = m[1], r11 = m[5], r12 = m[9];
  const r20 = m[2], r21 = m[6], r22 = m[10];
  const tx = m[12], ty = m[13], tz = m[14];
  out[0] = r00; out[1] = r01; out[2] = r02; out[3] = 0;
  out[4] = r10; out[5] = r11; out[6] = r12; out[7] = 0;
  out[8] = r20; out[9] = r21; out[10] = r22; out[11] = 0;
  out[12] = -(r00 * tx + r01 * ty + r02 * tz);
  out[13] = -(r10 * tx + r11 * ty + r12 * tz);
  out[14] = -(r20 * tx + r21 * ty + r22 * tz);
  out[15] = 1;
}

function perspectiveMatrix(out, fovL, fovR, fovU, fovD, near, far) {
  const xMin = Math.tan(fovL);
  const xMax = Math.tan(fovR);
  const yMin = Math.tan(fovD);
  const yMax = Math.tan(fovU);
  const invSpanX = 1 / (xMax - xMin);
  const invSpanY = 1 / (yMax - yMin);
  const invDepth = 1 / (near - far);
  out.fill(0);
  out[0] = 2 * invSpanX;
  out[5] = 2 * invSpanY;
  out[8] = (xMax + xMin) * invSpanX;
  out[9] = (yMax + yMin) * invSpanY;
  out[10] = (far + near) * invDepth;
  out[11] = -1;
  out[14] = 2 * far * near * invDepth;
}

function multiplyMat4(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  for (let c = 0; c < 4; c++) {
    const i = c * 4;
    const b0 = b[i], b1 = b[i + 1], b2 = b[i + 2], b3 = b[i + 3];
    out[i]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[i + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[i + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[i + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
}

const IDENTITY = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const layerVert2d = `
attribute vec2 aPos;
attribute vec2 aUv;
varying vec2 vUv;
uniform mat4 uMvp;
uniform vec4 uShape;
void main() {
  vUv = aUv;
  vec3 local;
  if (uShape.w > 0.5) {
    float phi = aPos.x * uShape.y;
    local = vec3(uShape.x * sin(phi), aPos.y * uShape.z, -uShape.x * cos(phi));
  } else {
    local = vec3(aPos.x * uShape.x, aPos.y * uShape.y, 0.0);
  }
  gl_Position = uMvp * vec4(local, 1.0);
}`;

const layerFrag2d = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec4 uUvRect;
uniform vec2 uTexSize;
uniform float uOpaque;
uniform float uLinearToSrgb;
vec3 toSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
void main() {
  vec2 halfTexel = 0.5 / uTexSize;
  vec2 uv = clamp(uUvRect.xy + vUv * uUvRect.zw, uUvRect.xy + halfTexel, uUvRect.xy + uUvRect.zw - halfTexel);
  vec4 c = texture2D(uTex, uv);
  if (uLinearToSrgb > 0.5) c.rgb = toSrgb(c.rgb);
  gl_FragColor = vec4(c.rgb, uOpaque > 0.5 ? 1.0 : c.a);
}`;

const layerVertArray = `#version 300 es
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
out vec2 vUv;
uniform mat4 uMvp;
uniform vec4 uShape;
void main() {
  vUv = aUv;
  vec3 local;
  if (uShape.w > 0.5) {
    float phi = aPos.x * uShape.y;
    local = vec3(uShape.x * sin(phi), aPos.y * uShape.z, -uShape.x * cos(phi));
  } else {
    local = vec3(aPos.x * uShape.x, aPos.y * uShape.y, 0.0);
  }
  gl_Position = uMvp * vec4(local, 1.0);
}`;

const layerFragArray = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vUv;
out vec4 outColor;
uniform sampler2DArray uTex;
uniform vec4 uUvRect;
uniform vec2 uTexSize;
uniform float uOpaque;
uniform float uLinearToSrgb;
uniform float uLayerIndex;
vec3 toSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
void main() {
  vec2 halfTexel = 0.5 / uTexSize;
  vec2 uv = clamp(uUvRect.xy + vUv * uUvRect.zw, uUvRect.xy + halfTexel, uUvRect.xy + uUvRect.zw - halfTexel);
  vec4 c = texture(uTex, vec3(uv, uLayerIndex));
  if (uLinearToSrgb > 0.5) c.rgb = toSrgb(c.rgb);
  outColor = vec4(c.rgb, uOpaque > 0.5 ? 1.0 : c.a);
}`;

function compileProgram(gl, vSrc, fSrc, bindAttribs) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  try {
    gl.shaderSource(vs, vSrc);
    gl.compileShader(vs);
    gl.shaderSource(fs, fSrc);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS) || !gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(program);
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    if (bindAttribs) {
      gl.bindAttribLocation(program, 0, 'aPos');
      gl.bindAttribLocation(program, 1, 'aUv');
    }
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    return {
      program,
      uMvp: gl.getUniformLocation(program, 'uMvp'),
      uShape: gl.getUniformLocation(program, 'uShape'),
      uTex: gl.getUniformLocation(program, 'uTex'),
      uUvRect: gl.getUniformLocation(program, 'uUvRect'),
      uTexSize: gl.getUniformLocation(program, 'uTexSize'),
      uOpaque: gl.getUniformLocation(program, 'uOpaque'),
      uLinearToSrgb: gl.getUniformLocation(program, 'uLinearToSrgb'),
      uLayerIndex: gl.getUniformLocation(program, 'uLayerIndex'),
    };
  } catch {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(program);
    return null;
  }
}

function buildCylinderVertices(segments) {
  const verts = new Float32Array(segments * 6 * 4);
  let ptr = 0;
  for (let i = 0; i < segments; i++) {
    const u0 = i / segments;
    const u1 = (i + 1) / segments;
    const s0 = u0 - 0.5;
    const s1 = u1 - 0.5;
    const tris = [
      s0, -0.5, u0, 0,
      s1, -0.5, u1, 0,
      s0,  0.5, u0, 1,
      s0,  0.5, u0, 1,
      s1, -0.5, u1, 0,
      s1,  0.5, u1, 1,
    ];
    verts.set(tris, ptr);
    ptr += tris.length;
  }
  return verts;
}

export function createLayerCompositor(gl, width, height) {
  const webgl2 = isWebGL2(gl);
  const vaoExt = webgl2 ? null : gl.getExtension('OES_vertex_array_object');
  const prog2d = compileProgram(gl, layerVert2d, layerFrag2d, true);
  const progArray = webgl2 ? compileProgram(gl, layerVertArray, layerFragArray, false) : null;
  if (!prog2d) return null;

  const outTex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  const quadBuf = gl.createBuffer();
  const cylBuf = gl.createBuffer();
  const quadVao = webgl2 ? gl.createVertexArray() : vaoExt ? vaoExt.createVertexArrayOES() : null;
  const cylVao = webgl2 ? gl.createVertexArray() : vaoExt ? vaoExt.createVertexArrayOES() : null;
  const cylCount = 48 * 6;

  const dispose = () => {
    if (gl.isContextLost()) return;
    gl.deleteProgram(prog2d.program);
    if (progArray) gl.deleteProgram(progArray.program);
    gl.deleteTexture(outTex);
    gl.deleteFramebuffer(fbo);
    gl.deleteBuffer(quadBuf);
    gl.deleteBuffer(cylBuf);
    if (quadVao) {
      if (webgl2) gl.deleteVertexArray(quadVao);
      else vaoExt?.deleteVertexArrayOES(quadVao);
    }
    if (cylVao) {
      if (webgl2) gl.deleteVertexArray(cylVao);
      else vaoExt?.deleteVertexArrayOES(cylVao);
    }
  };

  try {
    const prevFbo = gl.getParameter(webgl2 ? gl.DRAW_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
    const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const prevBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const prevVao = quadVao
      ? gl.getParameter(webgl2 ? gl.VERTEX_ARRAY_BINDING : vaoExt.VERTEX_ARRAY_BINDING_OES)
      : null;

    const bindMesh = (vao, buf, data) => {
      if (vao) {
        if (webgl2) gl.bindVertexArray(vao);
        else vaoExt.bindVertexArrayOES(vao);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      if (vao) {
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
      }
    };

    bindMesh(quadVao, quadBuf, new Float32Array([
      -0.5, -0.5, 0, 0,
       0.5, -0.5, 1, 0,
      -0.5,  0.5, 0, 1,
      -0.5,  0.5, 0, 1,
       0.5, -0.5, 1, 0,
       0.5,  0.5, 1, 1,
    ]));
    bindMesh(cylVao, cylBuf, buildCylinderVertices(48));

    if (quadVao) {
      if (webgl2) gl.bindVertexArray(prevVao);
      else vaoExt.bindVertexArrayOES(prevVao);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf);

    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);

    const fboTarget = webgl2 ? gl.DRAW_FRAMEBUFFER : gl.FRAMEBUFFER;
    gl.bindFramebuffer(fboTarget, fbo);
    gl.framebufferTexture2D(fboTarget, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    const complete = gl.checkFramebufferStatus(fboTarget) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(fboTarget, prevFbo);
    if (!complete) {
      dispose();
      return null;
    }

    const eyeWorld = [new Float32Array(16), new Float32Array(16)];
    const eyeView = [new Float32Array(16), new Float32Array(16)];
    const eyeProj = [new Float32Array(16), new Float32Array(16)];
    const headWorld = new Float32Array(16);
    const localPose = new Float32Array(16);
    const model = new Float32Array(16);
    const viewModel = new Float32Array(16);
    const mvp = new Float32Array(16);

    const premultiplied = (() => {
      try {
        const attrs = gl.getContextAttributes?.();
        return !attrs || attrs.premultipliedAlpha !== false;
      } catch {
        return true;
      }
    })();

    const saveAttrib = index => ({
      enabled: gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_ENABLED),
      size: gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_SIZE),
      type: gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_TYPE),
      normalized: gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_NORMALIZED),
      stride: gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_STRIDE),
      buf: gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING),
      offset: gl.getVertexAttribOffset(index, gl.VERTEX_ATTRIB_ARRAY_POINTER),
    });

    const restoreAttrib = (index, saved) => {
      if (saved.buf) {
        gl.bindBuffer(gl.ARRAY_BUFFER, saved.buf);
        gl.vertexAttribPointer(index, saved.size || 4, saved.type || gl.FLOAT, Boolean(saved.normalized), saved.stride || 0, saved.offset || 0);
      }
      if (saved.enabled) gl.enableVertexAttribArray(index);
      else gl.disableVertexAttribArray(index);
    };

    const eyeWidth = Math.floor(width / 2);

    return {
      width,
      height,
      texture: outTex,
      fbo,
      dispose,
      composite(entries, views, resolveLayerTex) {
        const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);
        const prevDrawFbo = gl.getParameter(webgl2 ? gl.DRAW_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
        const prevReadFbo = webgl2 ? gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) : prevDrawFbo;
        const prevViewport = gl.getParameter(gl.VIEWPORT);
        const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
        const prevBlend = gl.isEnabled(gl.BLEND);
        const prevBlendSrcRgb = gl.getParameter(gl.BLEND_SRC_RGB);
        const prevBlendDstRgb = gl.getParameter(gl.BLEND_DST_RGB);
        const prevBlendSrcAlpha = gl.getParameter(gl.BLEND_SRC_ALPHA);
        const prevBlendDstAlpha = gl.getParameter(gl.BLEND_DST_ALPHA);
        const prevBlendEqRgb = gl.getParameter(gl.BLEND_EQUATION_RGB);
        const prevBlendEqAlpha = gl.getParameter(gl.BLEND_EQUATION_ALPHA);
        const prevCull = gl.isEnabled(gl.CULL_FACE);
        const prevDepth = gl.isEnabled(gl.DEPTH_TEST);
        const prevStencil = gl.isEnabled(gl.STENCIL_TEST);
        const prevDither = gl.isEnabled(gl.DITHER);
        const prevDiscard = webgl2 ? gl.isEnabled(gl.RASTERIZER_DISCARD) : false;
        const prevMask = gl.getParameter(gl.COLOR_WRITEMASK);
        const prevClear = webgl2 ? null : gl.getParameter(gl.COLOR_CLEAR_VALUE);
        const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
        gl.activeTexture(gl.TEXTURE0);
        const prevTex2d = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const prevTexArr = webgl2 ? gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY) : null;
        const savedVao = quadVao
          ? gl.getParameter(webgl2 ? gl.VERTEX_ARRAY_BINDING : vaoExt.VERTEX_ARRAY_BINDING_OES)
          : null;
        const savedBuf = !quadVao ? gl.getParameter(gl.ARRAY_BUFFER_BINDING) : null;
        const savedAttr0 = !quadVao ? saveAttrib(0) : null;
        const savedAttr1 = !quadVao ? saveAttrib(1) : null;

        try {
          if (webgl2) {
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
            if (prevDiscard) gl.disable(gl.RASTERIZER_DISCARD);
          } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          }
          if (prevScissor) gl.disable(gl.SCISSOR_TEST);
          if (prevCull) gl.disable(gl.CULL_FACE);
          if (prevDepth) gl.disable(gl.DEPTH_TEST);
          if (prevStencil) gl.disable(gl.STENCIL_TEST);
          if (prevDither) gl.disable(gl.DITHER);
          gl.colorMask(true, true, true, true);
          gl.viewport(0, 0, width, height);
          if (prevClear) {
            gl.clearColor(0, 0, 0, 1);
            gl.clear(gl.COLOR_BUFFER_BIT);
          } else {
            gl.clearBufferfv(gl.COLOR, 0, OPAQUE_BLACK);
          }

          for (let eye = 0; eye < 2; eye++) {
            const off = eye * 11;
            poseMatrix(eyeWorld[eye], views, off);
            invertRigid(eyeView[eye], eyeWorld[eye]);
            perspectiveMatrix(eyeProj[eye], views[off + 7], views[off + 8], views[off + 9], views[off + 10], 0.01, 10000);
          }
          headWorld.set(eyeWorld[0]);
          headWorld[12] = 0.5 * (eyeWorld[0][12] + eyeWorld[1][12]);
          headWorld[13] = 0.5 * (eyeWorld[0][13] + eyeWorld[1][13]);
          headWorld[14] = 0.5 * (eyeWorld[0][14] + eyeWorld[1][14]);

          for (let eye = 0; eye < 2; eye++) {
            gl.viewport(eye === 0 ? 0 : eyeWidth, 0, eye === 0 ? eyeWidth : width - eyeWidth, height);

            for (let i = 0; i < entries.length; i++) {
              const entry = entries[i];
              if (!entry.listed || !entry.located) continue;
              const texInfo = resolveLayerTex(entry);
              if (!texInfo) continue;

              const isArrayTex = texInfo.textureType === 'texture-array';
              const prog = isArrayTex ? progArray : prog2d;
              if (!prog) continue;

              let u0 = 0, v0 = 0, du = 1, dv = 1, layerIndex = 0;
              if (entry.kind === 'projection') {
                if (isArrayTex) {
                  layerIndex = eye;
                } else {
                  const split = Math.floor(texInfo.width / 2);
                  u0 = eye === 0 ? 0 : split / texInfo.width;
                  du = (eye === 0 ? split : texInfo.width - split) / texInfo.width;
                }
              } else if (entry.layout === 'stereo-left-right') {
                u0 = eye === 0 ? 0 : 0.5;
                du = 0.5;
              } else if (entry.layout === 'stereo-top-bottom') {
                v0 = eye === 0 ? 0.5 : 0;
                dv = 0.5;
              } else if (entry.layout === 'stereo') {
                layerIndex = eye;
              }

              if (entry.blendTextureSourceAlpha) {
                gl.enable(gl.BLEND);
                gl.blendEquation(gl.FUNC_ADD);
                gl.blendFuncSeparate(
                  premultiplied ? gl.ONE : gl.SRC_ALPHA,
                  gl.ONE_MINUS_SRC_ALPHA,
                  gl.ONE,
                  gl.ONE_MINUS_SRC_ALPHA,
                );
              } else {
                gl.disable(gl.BLEND);
              }

              gl.useProgram(prog.program);
              gl.bindTexture(texInfo.target, texInfo.texture);
              gl.uniform1i(prog.uTex, 0);
              gl.uniform4f(prog.uUvRect, u0, v0, du, dv);
              gl.uniform2f(prog.uTexSize, texInfo.width, texInfo.height);
              gl.uniform1f(prog.uOpaque, entry.blendTextureSourceAlpha ? 0 : 1);
              gl.uniform1f(prog.uLinearToSrgb, texInfo.isSrgb ? 1 : 0);
              if (isArrayTex && prog.uLayerIndex !== null) {
                gl.uniform1f(prog.uLayerIndex, layerIndex);
              }

              if (entry.kind === 'projection') {
                gl.uniformMatrix4fv(prog.uMvp, false, IDENTITY);
                gl.uniform4f(prog.uShape, 2, 2, 0, 0);
              } else {
                poseMatrix(localPose, entry.pose, 0);
                if (entry.viewerSpace) {
                  multiplyMat4(model, headWorld, localPose);
                } else {
                  model.set(localPose);
                }
                multiplyMat4(viewModel, eyeView[eye], model);
                multiplyMat4(mvp, eyeProj[eye], viewModel);
                gl.uniformMatrix4fv(prog.uMvp, false, mvp);
                if (entry.kind === 'cylinder') {
                  if (!(entry.radius > 0) || !(entry.centralAngle > 0) || !(entry.aspectRatio > 0)) continue;
                  const angle = Math.min(entry.centralAngle, Math.PI * 2);
                  const cylHeight = (entry.radius * angle) / entry.aspectRatio;
                  gl.uniform4f(prog.uShape, entry.radius, angle, cylHeight, 1);
                } else {
                  gl.uniform4f(prog.uShape, entry.width, entry.height, 0, 0);
                }
              }

              const isCyl = entry.kind === 'cylinder';
              const vao = isCyl ? cylVao : quadVao;
              const buf = isCyl ? cylBuf : quadBuf;
              if (vao) {
                if (webgl2) gl.bindVertexArray(vao);
                else vaoExt.bindVertexArrayOES(vao);
              } else {
                gl.bindBuffer(gl.ARRAY_BUFFER, buf);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
                gl.enableVertexAttribArray(1);
                gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
              }
              gl.drawArrays(gl.TRIANGLES, 0, isCyl ? cylCount : 6);
            }
          }
          return outTex;
        } finally {
          if (quadVao) {
            if (webgl2) gl.bindVertexArray(savedVao);
            else vaoExt.bindVertexArrayOES(savedVao);
          } else {
            restoreAttrib(0, savedAttr0);
            restoreAttrib(1, savedAttr1);
            gl.bindBuffer(gl.ARRAY_BUFFER, savedBuf);
          }
          gl.bindTexture(gl.TEXTURE_2D, prevTex2d);
          if (webgl2) gl.bindTexture(gl.TEXTURE_2D_ARRAY, prevTexArr);
          gl.activeTexture(prevActive);
          if (prevClear) gl.clearColor(prevClear[0], prevClear[1], prevClear[2], prevClear[3]);
          gl.colorMask(prevMask[0], prevMask[1], prevMask[2], prevMask[3]);
          gl.blendEquationSeparate(prevBlendEqRgb, prevBlendEqAlpha);
          gl.blendFuncSeparate(prevBlendSrcRgb, prevBlendDstRgb, prevBlendSrcAlpha, prevBlendDstAlpha);
          if (prevBlend) gl.enable(gl.BLEND);
          else gl.disable(gl.BLEND);
          if (prevDither) gl.enable(gl.DITHER);
          if (prevStencil) gl.enable(gl.STENCIL_TEST);
          if (prevDepth) gl.enable(gl.DEPTH_TEST);
          if (prevCull) gl.enable(gl.CULL_FACE);
          if (prevScissor) gl.enable(gl.SCISSOR_TEST);
          if (webgl2 && prevDiscard) gl.enable(gl.RASTERIZER_DISCARD);
          gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
          gl.useProgram(prevProgram);
          if (webgl2) {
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
