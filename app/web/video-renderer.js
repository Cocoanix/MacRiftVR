const vertexSource = `#version 300 es
out vec2 clipPosition;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  clipPosition = p * 2.0 - 1.0;
  gl_Position = vec4(clipPosition, 0.0, 1.0);
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec2 clipPosition;
out vec4 color;
uniform sampler2D image;
uniform mat3 eyeRotation;
uniform vec3 eyePosition;
uniform vec2 heading;
uniform vec4 optics;
uniform int projection;
uniform vec4 crop;
uniform vec2 imageSize;
uniform float screenScale;
uniform float screenDistance;
const float pi = 3.14159265359;

vec3 toVideoSpace(vec3 p) {
  return vec3(heading.y * p.x - heading.x * p.z, p.y, heading.x * p.x + heading.y * p.z);
}

// 3 × 2 equi-angular cubemap, with the bottom faces rotated in the packed image.
vec2 cubemapUV(vec3 d, vec2 size) {
  vec3 axes = abs(d);
  vec2 face;
  vec2 tile;
  if (axes.z >= max(axes.x, axes.y)) {
    face = d.z < 0.0 ? vec2(d.x, -d.y) / axes.z : vec2(d.y, -d.x) / axes.z;
    tile = vec2(1.0, step(0.0, d.z));
  } else if (axes.x >= axes.y) {
    face = vec2(d.z * sign(d.x), -d.y) / axes.x;
    tile = vec2(d.x < 0.0 ? 0.0 : 2.0, 0.0);
  } else {
    face = vec2(-d.z * sign(d.y), -d.x) / axes.y;
    tile = vec2(d.y < 0.0 ? 0.0 : 2.0, 1.0);
  }
  vec2 uv = atan(face) * (2.0 / pi) + 0.5;
  vec2 padding = 2.0 / size;
  return padding + vec2((uv.x + tile.x) * (1.0 - 2.0 * padding.x) / 3.0,
                       uv.y * (0.5 - 2.0 * padding.y) + 0.5 * tile.y);
}

void main() {
  vec3 ray = normalize(toVideoSpace(eyeRotation * vec3((clipPosition + optics.zw) / optics.xy, -1.0)));
  vec2 size = imageSize * crop.zw;
  vec2 uv;
  if (projection == 0) {
    // A flat screen in front of the starting pose, with the source aspect ratio.
    vec3 origin = toVideoSpace(eyePosition);
    float distance = (-screenDistance - origin.z) / min(-0.00001, ray.z);
    if (ray.z >= 0.0 || distance <= 0.0) { color = vec4(0, 0, 0, 1); return; }
    float aspect = size.x / size.y;
    vec2 screen = vec2(3.2, 1.8) * screenScale;
    screen.x = min(screen.x, screen.y * aspect);
    screen.y = screen.x / aspect;
    vec2 hit = (origin + distance * ray).xy;
    uv = vec2(hit.x, -hit.y) / screen + 0.5;
  } else if (projection == 3) {
    uv = cubemapUV(ray, size);
  } else if (projection == 4) {
    // Equidistant 180° circular fisheye, centered in each eye's image.
    float radius = acos(clamp(-ray.z, -1.0, 1.0)) / pi;
    if (radius > 0.5) { color = vec4(0, 0, 0, 1); return; }
    vec2 direction = ray.xy / max(length(ray.xy), 0.00001);
    uv = 0.5 + vec2(direction.x, -direction.y) * radius * (min(size.x, size.y) / size);
  } else {
    float span = projection == 1 ? pi : 2.0 * pi;
    uv = vec2(0.5 + atan(ray.x, -ray.z) / span, 0.5 - asin(clamp(ray.y, -1.0, 1.0)) / pi);
  }
  if (any(lessThan(uv, vec2(0))) || any(greaterThan(uv, vec2(1)))) {
    color = vec4(0, 0, 0, 1);
    return;
  }
  // Keep linear filtering from mixing the adjoining eye's pixels.
  vec2 halfTexel = 0.5 / size;
  color = vec4(texture(image, crop.xy + clamp(uv, halfTexel, 1.0 - halfTexel) * crop.zw).rgb, 1);
}`;

const hudVertexSource = `#version 300 es
layout(location = 0) in vec2 aQuad;
out vec2 vUv;
uniform mat4 uViewProj;
uniform vec3 uAnchorPos;
uniform vec2 uHeading;
uniform vec3 uHudCenter;
uniform vec2 uHudSize;
uniform float uHudTilt;

vec3 anchoredToWorld(vec3 q) {
  return uAnchorPos + vec3(uHeading.y * q.x + uHeading.x * q.z, q.y, -uHeading.x * q.x + uHeading.y * q.z);
}

void main() {
  vec3 up = vec3(0.0, cos(uHudTilt), -sin(uHudTilt));
  vec3 localPos = uHudCenter + vec3(aQuad.x * uHudSize.x, 0.0, 0.0) + up * (aQuad.y * uHudSize.y);
  vUv = vec2(aQuad.x + 0.5, 0.5 - aQuad.y);
  gl_Position = uViewProj * vec4(anchoredToWorld(localPos), 1.0);
}`;

const hudFragmentSource = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 color;
uniform sampler2D uHudTex;
uniform float uOpacity;
void main() {
  vec4 texel = texture(uHudTex, vUv);
  color = vec4(texel.rgb, texel.a * uOpacity);
}`;

const rayVertexSource = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aAlpha;
out float vAlpha;
uniform mat4 uViewProj;
uniform vec3 uAnchorPos;
uniform vec2 uHeading;

vec3 anchoredToWorld(vec3 q) {
  return uAnchorPos + vec3(uHeading.y * q.x + uHeading.x * q.z, q.y, -uHeading.x * q.x + uHeading.y * q.z);
}

void main() {
  vAlpha = aAlpha;
  gl_Position = uViewProj * vec4(anchoredToWorld(aPos), 1.0);
}`;

const rayFragmentSource = `#version 300 es
precision highp float;
in float vAlpha;
out vec4 color;
uniform vec4 uRayColor;
void main() {
  color = vec4(uRayColor.rgb, uRayColor.a * vAlpha);
}`;

function makeProgram(gl, vSrc = vertexSource, fSrc = fragmentSource) {
  const sources = [[gl.VERTEX_SHADER, vSrc], [gl.FRAGMENT_SHADER, fSrc]];
  const program = gl.createProgram();
  try {
    for (const [type, source] of sources) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      const compiled = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
      if (compiled) gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!compiled) throw new Error('Chrome could not compile the VR video renderer.');
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('Chrome could not start the VR video renderer.');
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

export function videoRenderer() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { xrCompatible: true, antialias: false, depth: false });
  if (!gl) throw new Error('Chrome could not open WebGL for VR video.');
  const program = makeProgram(gl);
  const hudProgram = makeProgram(gl, hudVertexSource, hudFragmentSource);
  const rayProgram = makeProgram(gl, rayVertexSource, rayFragmentSource);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const hudTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, hudTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const quadVao = gl.createVertexArray();
  const quadBuf = gl.createBuffer();
  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const rayVao = gl.createVertexArray();
  const rayBuf = gl.createBuffer();
  gl.bindVertexArray(rayVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, rayBuf);
  gl.bufferData(gl.ARRAY_BUFFER, 24 * 4, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
  gl.bindVertexArray(null);

  const uniform = Object.fromEntries(
    ['eyeRotation', 'eyePosition', 'heading', 'optics', 'projection', 'crop', 'imageSize', 'screenScale', 'screenDistance']
      .map(name => [name, gl.getUniformLocation(program, name)]),
  );
  const hudUniform = Object.fromEntries(
    ['uViewProj', 'uAnchorPos', 'uHeading', 'uHudCenter', 'uHudSize', 'uHudTilt', 'uHudTex', 'uOpacity']
      .map(name => [name, gl.getUniformLocation(hudProgram, name)]),
  );
  const rayUniform = Object.fromEntries(
    ['uViewProj', 'uAnchorPos', 'uHeading', 'uRayColor']
      .map(name => [name, gl.getUniformLocation(rayProgram, name)]),
  );

  let lastTime;
  let sourceURL;
  let width = 0;
  let height = 0;
  let anchor;
  let hudUploaded = false;
  const rotation = new Float32Array(9);
  const viewProj = new Float32Array(16);
  const rayVerts = new Float32Array(24);

  function mulMat4(out, a, b) {
    for (let col = 0; col < 4; col++) {
      const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
      out[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
  }

  function ensureAnchor(pose) {
    if (!anchor) {
      const { matrix, position } = pose.transform;
      const length = Math.hypot(matrix[8], matrix[10]);
      const heading = length > 0.001 ? [matrix[8] / length, matrix[10] / length] : [0, 1];
      anchor = { heading, position: { x: position.x, y: position.y, z: position.z } };
    }
    return anchor;
  }

  function toAnchoredPoint(p) {
    if (!anchor) return [p[0], p[1], p[2]];
    const dx = p[0] - anchor.position.x;
    const dy = p[1] - anchor.position.y;
    const dz = p[2] - anchor.position.z;
    const [hx, hy] = anchor.heading;
    return [hy * dx - hx * dz, dy, hx * dx + hy * dz];
  }

  function toAnchoredDir(d) {
    if (!anchor) return [d[0], d[1], d[2]];
    const [hx, hy] = anchor.heading;
    return [hy * d[0] - hx * d[2], d[1], hx * d[0] + hy * d[2]];
  }

  function upload(video) {
    if (gl.isContextLost()) throw new Error('Chrome lost its video renderer.');
    if (video.mediaKeys) throw new Error('This video uses protected playback.');
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
    if (lastTime === video.currentTime && sourceURL === video.currentSrc &&
        width === video.videoWidth && height === video.videoHeight) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Chrome could not use this video as a VR texture.');
    width = video.videoWidth;
    height = video.videoHeight;
    lastTime = video.currentTime;
    sourceURL = video.currentSrc;
  }

  return {
    gl,
    upload,
    recenter() { anchor = undefined; },
    ensureAnchor,
    toAnchoredPoint,
    toAnchoredDir,
    render(layer, pose, options, hud) {
      const { projection, stereo, screenScale = 1, screenDistance = 3 } = options;
      ensureAnchor(pose);
      if (hud && hud.opacity > 0.01 && (hud.textureDirty || !hudUploaded)) {
        gl.bindTexture(gl.TEXTURE_2D, hudTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, hud.canvas);
        hudUploaded = true;
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      if (!width || !height) {
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      } else {
        gl.useProgram(program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform2fv(uniform.heading, anchor.heading);
        gl.uniform1i(uniform.projection, projection);
        gl.uniform2f(uniform.imageSize, width, height);
        gl.uniform1f(uniform.screenScale, screenScale);
        gl.uniform1f(uniform.screenDistance, screenDistance);
        for (const view of pose.views) {
          const viewport = layer.getViewport(view);
          gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
          const { matrix, position } = view.transform;
          rotation.set(matrix.subarray(0, 3), 0);
          rotation.set(matrix.subarray(4, 7), 3);
          rotation.set(matrix.subarray(8, 11), 6);
          gl.uniformMatrix3fv(uniform.eyeRotation, false, rotation);
          gl.uniform3f(uniform.eyePosition, position.x - anchor.position.x,
            position.y - anchor.position.y, position.z - anchor.position.z);
          const optics = view.projectionMatrix;
          gl.uniform4f(uniform.optics, optics[0], optics[5], optics[8], optics[9]);
          const swapped = stereo === 'rl' || stereo === 'bt';
          const eye = Number((view.eye === 'right') !== swapped);
          const sideBySide = stereo === 'lr' || stereo === 'rl';
          const stacked = stereo === 'tb' || stereo === 'bt';
          gl.uniform4f(uniform.crop, sideBySide ? eye * 0.5 : 0, stacked ? eye * 0.5 : 0,
            sideBySide ? 0.5 : 1, stacked ? 0.5 : 1);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }

      if (hud && (hud.opacity > 0.01 || hud.rays.length > 0)) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        for (const view of pose.views) {
          const viewport = layer.getViewport(view);
          gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
          mulMat4(viewProj, view.projectionMatrix, view.transform.inverse.matrix);

          if (hud.opacity > 0.01 && hudUploaded) {
            gl.useProgram(hudProgram);
            gl.bindVertexArray(quadVao);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, hudTex);
            gl.uniform1i(hudUniform.uHudTex, 0);
            gl.uniformMatrix4fv(hudUniform.uViewProj, false, viewProj);
            gl.uniform3f(hudUniform.uAnchorPos, anchor.position.x, anchor.position.y, anchor.position.z);
            gl.uniform2fv(hudUniform.uHeading, anchor.heading);
            gl.uniform3fv(hudUniform.uHudCenter, hud.hudCenter);
            gl.uniform2f(hudUniform.uHudSize, hud.hudWidth, hud.hudHeight);
            gl.uniform1f(hudUniform.uHudTilt, hud.hudTilt);
            gl.uniform1f(hudUniform.uOpacity, hud.opacity);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
          }

          if (hud.rays.length > 0) {
            gl.useProgram(rayProgram);
            gl.bindVertexArray(rayVao);
            gl.uniformMatrix4fv(rayUniform.uViewProj, false, viewProj);
            gl.uniform3f(rayUniform.uAnchorPos, anchor.position.x, anchor.position.y, anchor.position.z);
            gl.uniform2fv(rayUniform.uHeading, anchor.heading);
            const eyeAnch = toAnchoredPoint([view.transform.position.x, view.transform.position.y, view.transform.position.z]);
            for (const ray of hud.rays) {
              const dx = ray.end[0] - ray.origin[0], dy = ray.end[1] - ray.origin[1], dz = ray.end[2] - ray.origin[2];
              const vx = eyeAnch[0] - ray.origin[0], vy = eyeAnch[1] - ray.origin[1], vz = eyeAnch[2] - ray.origin[2];
              let sx = dy * vz - dz * vy, sy = dz * vx - dx * vz, sz = dx * vy - dy * vx;
              const sl = Math.hypot(sx, sy, sz) || 1;
              sx /= sl; sy /= sl; sz /= sl;
              const w0 = 0.0042, w1 = 0.002;
              const a0 = 0.2, a1 = ray.active ? 0.98 : 0.8;
              rayVerts.set([
                ray.origin[0] - sx * w0, ray.origin[1] - sy * w0, ray.origin[2] - sz * w0, a0,
                ray.origin[0] + sx * w0, ray.origin[1] + sy * w0, ray.origin[2] + sz * w0, a0,
                ray.end[0] - sx * w1, ray.end[1] - sy * w1, ray.end[2] - sz * w1, a1,
                ray.end[0] - sx * w1, ray.end[1] - sy * w1, ray.end[2] - sz * w1, a1,
                ray.origin[0] + sx * w0, ray.origin[1] + sy * w0, ray.origin[2] + sz * w0, a0,
                ray.end[0] + sx * w1, ray.end[1] + sy * w1, ray.end[2] + sz * w1, a1,
              ]);
              gl.bindBuffer(gl.ARRAY_BUFFER, rayBuf);
              gl.bufferSubData(gl.ARRAY_BUFFER, 0, rayVerts);
              gl.uniform4f(rayUniform.uRayColor, ray.active ? 0.796 : 1, ray.active ? 0.714 : 1, 1, 1);
              gl.drawArrays(gl.TRIANGLES, 0, 6);
            }
          }
        }
        gl.bindVertexArray(null);
        gl.disable(gl.BLEND);
      }
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteTexture(hudTex);
      gl.deleteBuffer(quadBuf);
      gl.deleteBuffer(rayBuf);
      gl.deleteVertexArray(quadVao);
      gl.deleteVertexArray(rayVao);
      gl.deleteProgram(program);
      gl.deleteProgram(hudProgram);
      gl.deleteProgram(rayProgram);
    },
  };
}
