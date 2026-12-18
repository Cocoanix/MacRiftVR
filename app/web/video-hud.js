import { robotoBoldBase64, videoIcons } from '../generated/video-assets.js';

const HUD_CANVAS_W = 1040;
const HUD_CANVAS_H = 456;
const MAIN_TOP = 200;
const SETTINGS_BOTTOM = 188;
const HUD_WORLD_W = 0.96;
const HUD_WORLD_H = HUD_WORLD_W * (HUD_CANVAS_H / HUD_CANVAS_W);
const HUD_CENTER = [0, -0.39, -1.15];
const HUD_TILT = 0.42;

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const PROJECTION_LABELS = ['Flat', '180°', '360°', '360° EAC', 'Fisheye'];
const LAYOUT_ITEMS = [
  ['mono', 'Mono'],
  ['lr', 'SBS L/R'],
  ['rl', 'SBS R/L'],
  ['tb', 'Top/Bot'],
  ['bt', 'Bot/Top'],
];

const COLORS = {
  bg: '#000000',
  surface: '#1c1c1c',
  hover: '#292929',
  divider: '#242424',
  boundary: '#5d5d5d',
  accent: '#cbb6ff',
  accentHover: '#e0d2ff',
  text: '#ffffff',
  disabled: '#787878',
  onAccent: '#000000',
};

let fontLoaded = false;
export function ensureCocoanixFont() {
  if (fontLoaded) return;
  fontLoaded = true;
  try {
    const bytes = Uint8Array.fromBase64(robotoBoldBase64);
    const face = new FontFace('MacRiftRoboto', bytes, { weight: '700', style: 'normal' });
    document.fonts.add(face);
    void face.load();
  } catch {}
}

const iconCache = new Map();
function drawIcon(ctx, name, cx, cy, size, color) {
  let path = iconCache.get(name);
  if (path === undefined) {
    const d = videoIcons[name];
    path = d ? new Path2D(d) : null;
    iconCache.set(name, path);
  }
  if (!path) return;
  ctx.save();
  ctx.translate(cx - size / 2, cy + size / 2);
  ctx.scale(size / 960, size / 960);
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.restore();
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return 'Live';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

export function createVideoHud({ video, getState, onAction }) {
  ensureCocoanixFont();
  const canvas = document.createElement('canvas');
  canvas.width = HUD_CANVAS_W;
  canvas.height = HUD_CANVAS_H;
  const ctx = canvas.getContext('2d');

  let visible = true;
  let settingsOpen = false;
  let opacity = 1;
  let lastInteraction = performance.now();
  let lastDrawKey = '';
  let dirty = true;

  let pointer = null;
  let activeDrag = null;
  let dragSourceId = null;

  const prevButtons = new Map();
  const stickRepeatAt = new Map();
  let gazeTargetId = null;
  let gazeStart = 0;
  let gazeConsumed = false;
  let wasLookingDown = false;

  const hudRight = [1, 0, 0];
  const hudUp = [0, Math.cos(HUD_TILT), -Math.sin(HUD_TILT)];
  const hudNormal = [0, Math.sin(HUD_TILT), Math.cos(HUD_TILT)];

  function buildControls(state) {
    const controls = [];
    const pill = (id, x, y, w, h, opts = {}) => controls.push({ id, x, y, w, h, r: h / 2, ...opts });

    // Advanced settings dropdown card (y = 0..188, shown above main bar)
    if (settingsOpen) {
      pill('speedDown', 94, 16, 44, 44, { label: '−', aria: 'Slower playback' });
      pill('speedUp', 208, 16, 44, 44, { label: '+', aria: 'Faster playback' });

      const flat = state.projection === 0;
      pill('sizeDown', 350, 16, 44, 44, { icon: 'zoom_out', disabled: !flat, aria: 'Smaller screen' });
      pill('sizeUp', 474, 16, 44, 44, { icon: 'zoom_in', disabled: !flat, aria: 'Larger screen' });
      pill('distDown', 610, 16, 44, 44, { label: '−', disabled: !flat, aria: 'Closer screen' });
      pill('distUp', 734, 16, 44, 44, { label: '+', disabled: !flat, aria: 'Farther screen' });
      pill('recenter', 862, 16, 154, 44, { icon: 'my_location', label: 'Recenter' });

      const projWidths = [120, 108, 108, 152, 134];
      let px = 148;
      PROJECTION_LABELS.forEach((label, idx) => {
        const w = projWidths[idx];
        pill(`proj:${idx}`, px, 74, w, 44, { label, selected: state.projection === idx });
        px += w + 10;
      });

      const layoutWidths = [110, 132, 132, 132, 132];
      let lx = 148;
      LAYOUT_ITEMS.forEach(([value, label], idx) => {
        const w = layoutWidths[idx];
        pill(`layout:${value}`, lx, 130, w, 44, { label, selected: state.stereo === value });
        lx += w + 10;
      });
    }

    // Simplified main bar (y = 200..456)
    pill('settings', 648, 218, 136, 44, { icon: 'tune', label: 'Settings', selected: settingsOpen });
    pill('recenterQuick', 792, 218, 44, 44, { icon: 'my_location', aria: 'Recenter' });
    pill('hide', 844, 218, 44, 44, { icon: 'visibility_off', aria: 'Hide UI' });
    pill('exit', 896, 218, 120, 44, { icon: 'logout', label: 'Exit VR' });

    controls.push({ id: 'seek', x: 108, y: 274, w: 824, h: 56, r: 0, kind: 'slider' });

    pill('back10', 24, 344, 48, 48, { icon: 'replay_10', aria: 'Back 10 seconds' });
    pill('play', 82, 344, 76, 48, {
      icon: state.paused ? 'play_arrow' : 'pause',
      primary: true,
      aria: state.paused ? 'Play' : 'Pause',
    });
    pill('fwd10', 168, 344, 48, 48, { icon: 'forward_10', aria: 'Forward 10 seconds' });

    pill('mute', 718, 344, 48, 48, {
      icon: state.muted || state.volume === 0 ? 'volume_off' : 'volume_up',
      aria: state.muted ? 'Unmute' : 'Mute',
    });
    controls.push({ id: 'volume', x: 776, y: 344, w: 164, h: 48, r: 0, kind: 'slider' });

    return controls;
  }

  function wake() {
    if (!visible) {
      visible = true;
      dirty = true;
    }
    lastInteraction = performance.now();
  }

  function hideHud() {
    if (visible || settingsOpen) {
      visible = false;
      settingsOpen = false;
      activeDrag = null;
      dragSourceId = null;
      dirty = true;
    }
  }

  function toggleVisible() {
    if (visible) hideHud();
    else wake();
  }

  function hitTest(controls, u, v) {
    for (const c of controls) {
      if (u >= c.x && u <= c.x + c.w && v >= c.y && v <= c.y + c.h) return c;
    }
    return null;
  }

  function applySlider(id, u, controls) {
    const c = controls.find(item => item.id === id);
    if (!c) return;
    const ratio = clamp((u - c.x) / c.w, 0, 1);
    if (id === 'seek' && Number.isFinite(video.duration) && video.duration > 0) {
      onAction('seek', ratio * video.duration);
    } else if (id === 'volume') {
      onAction('volume', ratio);
    }
    dirty = true;
  }

  function triggerControl(c, u, controls, pulse) {
    if (!c || c.disabled) return;
    wake();
    pulse?.();
    if (c.kind === 'slider') {
      applySlider(c.id, u, controls);
      return;
    }
    if (c.id === 'settings') {
      settingsOpen = !settingsOpen;
    } else if (c.id.startsWith('proj:')) {
      onAction('projection', Number(c.id.slice(5)));
    } else if (c.id.startsWith('layout:')) {
      onAction('stereo', c.id.slice(7));
    } else if (c.id === 'play') {
      onAction('togglePlay');
    } else if (c.id === 'back10') {
      onAction('skip', -10);
    } else if (c.id === 'fwd10') {
      onAction('skip', 10);
    } else if (c.id === 'speedDown' || c.id === 'speedUp') {
      const idx = SPEEDS.findIndex(s => Math.abs(s - video.playbackRate) < 0.05);
      const cur = idx >= 0 ? idx : 2;
      const next = clamp(cur + (c.id === 'speedUp' ? 1 : -1), 0, SPEEDS.length - 1);
      onAction('speed', SPEEDS[next]);
    } else if (c.id === 'mute') {
      onAction('toggleMute');
    } else if (c.id === 'sizeDown') {
      onAction('screenScale', -0.15);
    } else if (c.id === 'sizeUp') {
      onAction('screenScale', 0.15);
    } else if (c.id === 'distDown') {
      onAction('screenDistance', -0.4);
    } else if (c.id === 'distUp') {
      onAction('screenDistance', 0.4);
    } else if (c.id === 'recenter' || c.id === 'recenterQuick') {
      onAction('recenter');
    } else if (c.id === 'hide') {
      hideHud();
    } else if (c.id === 'exit') {
      onAction('exit');
    }
    dirty = true;
  }

  function intersectHud(origin, dir) {
    const denom = dir[0] * hudNormal[0] + dir[1] * hudNormal[1] + dir[2] * hudNormal[2];
    if (denom >= -0.001) return null;
    const diff = [HUD_CENTER[0] - origin[0], HUD_CENTER[1] - origin[1], HUD_CENTER[2] - origin[2]];
    const t = (diff[0] * hudNormal[0] + diff[1] * hudNormal[1] + diff[2] * hudNormal[2]) / denom;
    if (t <= 0.1 || t > 10) return null;
    const hit = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
    const rel = [hit[0] - HUD_CENTER[0], hit[1] - HUD_CENTER[1], hit[2] - HUD_CENTER[2]];
    const dx = rel[0] * hudRight[0] + rel[1] * hudRight[1] + rel[2] * hudRight[2];
    const dy = rel[0] * hudUp[0] + rel[1] * hudUp[1] + rel[2] * hudUp[2];
    if (Math.abs(dx) > HUD_WORLD_W / 2 || Math.abs(dy) > HUD_WORLD_H / 2) return null;
    const u = (dx / HUD_WORLD_W + 0.5) * HUD_CANVAS_W;
    const v = (0.5 - dy / HUD_WORLD_H) * HUD_CANVAS_H;
    // When settings dropdown is closed, the upper region is transparent and passes clicks through to the screen.
    if (!settingsOpen && v < MAIN_TOP) return null;
    if (settingsOpen && v > SETTINGS_BOTTOM && v < MAIN_TOP) return null;
    return { t, hit, u, v };
  }

  function draw(state, controls, hovered) {
    ctx.clearRect(0, 0, HUD_CANVAS_W, HUD_CANVAS_H);
    ctx.textBaseline = 'middle';
    const font = '700 17px MacRiftRoboto, system-ui, sans-serif';

    // Optional Advanced Settings card above main bar
    if (settingsOpen) {
      roundRectPath(ctx, 1, 1, HUD_CANVAS_W - 2, SETTINGS_BOTTOM - 2, 16);
      ctx.fillStyle = COLORS.bg;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#343434';
      ctx.stroke();

      ctx.font = '700 16px MacRiftRoboto, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = COLORS.text;
      ctx.fillText('Speed', 24, 38);
      ctx.fillText('Projection', 24, 96);
      ctx.fillText('3D layout', 24, 152);

      ctx.textAlign = 'center';
      ctx.fillText(`${Number(state.playbackRate.toFixed(2))}×`, 173, 38);

      ctx.fillStyle = state.projection === 0 ? COLORS.text : COLORS.disabled;
      ctx.textAlign = 'left';
      ctx.fillText('Size', 300, 38);
      ctx.fillText('Dist', 562, 38);
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(state.screenScale * 100)}%`, 434, 38);
      ctx.fillText(`${state.screenDistance.toFixed(1)}m`, 694, 38);
    }

    // Simplified Main Bar (y = MAIN_TOP..HUD_CANVAS_H)
    roundRectPath(ctx, 1, MAIN_TOP + 1, HUD_CANVAS_W - 2, HUD_CANVAS_H - MAIN_TOP - 2, 16);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#343434';
    ctx.stroke();

    drawIcon(ctx, 'head_mounted_device', 42, 240, 28, COLORS.accent);
    ctx.font = '700 23px MacRiftRoboto, system-ui, sans-serif';
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = 'left';
    ctx.fillText('MacRiftVR', 66, 240);

    const layoutName = LAYOUT_ITEMS.find(([v]) => v === state.stereo)?.[1] ?? 'Mono';
    const summary = `${PROJECTION_LABELS[state.projection]} · ${layoutName} · ${Number(state.playbackRate.toFixed(2))}×`;
    ctx.font = '700 16px MacRiftRoboto, system-ui, sans-serif';
    ctx.fillText(summary, 200, 241);

    // Seek timestamps
    ctx.font = '700 18px MacRiftRoboto, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(formatTime(state.currentTime), 24, 302);
    ctx.textAlign = 'right';
    ctx.fillText(formatTime(state.duration), 1016, 302);

    // Volume readout
    ctx.font = '700 16px MacRiftRoboto, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(state.muted ? 'Muted' : `${Math.round(state.volume * 100)}%`, 1016, 368);

    // Draw controls
    for (const c of controls) {
      const isHover = hovered && hovered.id === c.id;
      if (c.kind === 'slider') {
        const cy = c.y + c.h / 2;
        const trackH = 8;
        roundRectPath(ctx, c.x, cy - trackH / 2, c.w, trackH, trackH / 2);
        ctx.fillStyle = COLORS.divider;
        ctx.fill();

        const ratio = c.id === 'seek'
          ? (Number.isFinite(state.duration) && state.duration > 0 ? clamp(state.currentTime / state.duration, 0, 1) : 0)
          : (state.muted ? 0 : clamp(state.volume, 0, 1));

        if (c.id === 'seek' && state.bufferedRatio > 0) {
          roundRectPath(ctx, c.x, cy - trackH / 2, Math.max(trackH, c.w * state.bufferedRatio), trackH, trackH / 2);
          ctx.fillStyle = '#3a3a3a';
          ctx.fill();
        }
        if (ratio > 0) {
          roundRectPath(ctx, c.x, cy - trackH / 2, Math.max(trackH, c.w * ratio), trackH, trackH / 2);
          ctx.fillStyle = COLORS.accent;
          ctx.fill();
        }
        const knobX = c.x + c.w * ratio;
        const knobR = isHover || activeDrag === c.id ? 11 : 8;
        ctx.beginPath();
        ctx.arc(knobX, cy, knobR, 0, Math.PI * 2);
        ctx.fillStyle = isHover || activeDrag === c.id ? COLORS.accent : COLORS.text;
        ctx.fill();

        if (c.id === 'seek' && isHover && pointer && Number.isFinite(state.duration) && state.duration > 0) {
          const hoverRatio = clamp((pointer.u - c.x) / c.w, 0, 1);
          const preview = formatTime(hoverRatio * state.duration);
          const px = clamp(pointer.u, c.x + 36, c.x + c.w - 36);
          roundRectPath(ctx, px - 36, c.y - 6, 72, 26, 13);
          ctx.fillStyle = COLORS.surface;
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = COLORS.boundary;
          ctx.stroke();
          ctx.font = '700 13px MacRiftRoboto, system-ui, sans-serif';
          ctx.fillStyle = COLORS.text;
          ctx.textAlign = 'center';
          ctx.fillText(preview, px, c.y + 7);
        }
        continue;
      }

      const bg = c.primary || c.selected
        ? (isHover ? COLORS.accentHover : COLORS.accent)
        : (isHover && !c.disabled ? COLORS.hover : COLORS.surface);
      const fg = c.disabled ? COLORS.disabled : (c.primary || c.selected ? COLORS.onAccent : COLORS.text);

      roundRectPath(ctx, c.x, c.y, c.w, c.h, c.r);
      ctx.fillStyle = bg;
      ctx.fill();
      if (isHover && !c.disabled) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = c.primary || c.selected ? COLORS.text : COLORS.accent;
        ctx.stroke();
      }

      ctx.font = font;
      ctx.fillStyle = fg;
      if (c.icon && c.label) {
        drawIcon(ctx, c.icon, c.x + 24, c.y + c.h / 2, 20, fg);
        ctx.textAlign = 'left';
        ctx.fillText(c.label, c.x + 40, c.y + c.h / 2 + 1);
      } else if (c.icon) {
        drawIcon(ctx, c.icon, c.x + c.w / 2, c.y + c.h / 2, 24, fg);
      } else if (c.label) {
        ctx.textAlign = 'center';
        ctx.fillText(c.label, c.x + c.w / 2, c.y + c.h / 2 + 1);
      }
    }

    // Footer status
    ctx.font = '700 15px MacRiftRoboto, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = COLORS.text;
    ctx.fillText(state.statusText || 'Playing in the Rift', 24, 424);

    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.disabled;
    ctx.fillText(state.hasControllers ? 'Click outside panel to hide  ·  B/Y: HUD' : 'Dwell on control to select', 1016, 424);

    // Pointer reticle / dwell ring
    if (pointer && pointer.u >= 0 && pointer.u <= HUD_CANVAS_W && pointer.v >= 0 && pointer.v <= HUD_CANVAS_H) {
      ctx.beginPath();
      ctx.arc(pointer.u, pointer.v, pointer.isGaze ? 6 : 7, 0, Math.PI * 2);
      ctx.fillStyle = hovered && !hovered.disabled ? COLORS.accent : COLORS.text;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = COLORS.bg;
      ctx.stroke();

      if (pointer.isGaze && pointer.dwellProgress > 0) {
        ctx.beginPath();
        ctx.arc(pointer.u, pointer.v, 14, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pointer.dwellProgress);
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = COLORS.accent;
        ctx.stroke();
      }
    }
  }

  function update(frame, refSpace, toAnchoredPoint, toAnchoredDir, viewerPose) {
    const now = performance.now();
    const state = getState();
    const controls = buildControls(state);
    const rays = [];
    let bestPointer = null;
    let hasControllers = false;

    for (const source of frame.session.inputSources) {
      if (!source.targetRaySpace) continue;
      const rayPose = frame.getPose(source.targetRaySpace, refSpace);
      if (!rayPose) continue;
      hasControllers = true;
      const m = rayPose.transform.matrix;
      const origin = toAnchoredPoint([m[12], m[13], m[14]]);
      const dir = toAnchoredDir([-m[8], -m[9], -m[10]]);
      const hit = visible ? intersectHud(origin, dir) : null;
      const hovered = hit ? hitTest(controls, hit.u, hit.v) : null;

      const gp = source.gamepad;
      const key = source.handedness || 'none';
      const prev = prevButtons.get(key) || { trigger: false, primary: false, secondary: false };
      const trigger = Boolean(gp?.buttons[0]?.pressed);
      const primary = Boolean(gp?.buttons[4]?.pressed);
      const secondary = Boolean(gp?.buttons[5]?.pressed);
      const triggerJust = trigger && !prev.trigger;
      const primaryJust = primary && !prev.primary;
      const secondaryJust = secondary && !prev.secondary;
      prevButtons.set(key, { trigger, primary, secondary });

      const pulse = () => {
        try { void gp?.hapticActuators?.[0]?.pulse(0.3, 18); } catch {}
      };

      if (secondaryJust) {
        toggleVisible();
        pulse();
      } else if (!visible && triggerJust) {
        wake();
        pulse();
      } else if (visible) {
        if (activeDrag && dragSourceId === key) {
          if (trigger && hit) {
            applySlider(activeDrag, hit.u, controls);
            lastInteraction = now;
          } else if (!trigger) {
            activeDrag = null;
            dragSourceId = null;
          }
        }
        if ((triggerJust || primaryJust) && hit) {
          if (hovered?.kind === 'slider' && triggerJust) {
            activeDrag = hovered.id;
            dragSourceId = key;
          }
          triggerControl(hovered, hit.u, controls, pulse);
        } else if (triggerJust && !hit && !activeDrag) {
          // Clicking anywhere on the video screen away from the HUD panel hides the UI.
          hideHud();
          pulse();
        } else if (primaryJust && !hit) {
          onAction('togglePlay');
          wake();
          pulse();
        }
      }

      const sx = gp?.axes?.[2] ?? 0;
      const sy = gp?.axes?.[3] ?? 0;
      if (Math.abs(sx) > 0.6 || Math.abs(sy) > 0.6) {
        const nextAt = stickRepeatAt.get(key) ?? 0;
        if (now >= nextAt) {
          stickRepeatAt.set(key, now + 260);
          wake();
          if (Math.abs(sx) >= Math.abs(sy)) onAction('skip', sx > 0 ? 10 : -10);
          else onAction('volumeDelta', sy < 0 ? 0.06 : -0.06);
          pulse();
        }
      } else {
        stickRepeatAt.set(key, 0);
      }

      const endPoint = hit
        ? hit.hit
        : [origin[0] + dir[0] * 1.6, origin[1] + dir[1] * 1.6, origin[2] + dir[2] * 1.6];
      rays.push({ origin, end: endPoint, active: Boolean(hovered && !hovered.disabled) });
      if (hit && (!bestPointer || (activeDrag && dragSourceId === key))) {
        bestPointer = { u: hit.u, v: hit.v, hit: hovered, isGaze: false, dwellProgress: 0 };
      }
    }

    if (!hasControllers && viewerPose) {
      const m = viewerPose.transform.matrix;
      const origin = toAnchoredPoint([m[12], m[13], m[14]]);
      const dir = toAnchoredDir([-m[8], -m[9], -m[10]]);
      const lookingDown = dir[1] < -0.34;
      if (!visible && lookingDown && !wasLookingDown) wake();
      wasLookingDown = lookingDown;

      const hit = visible ? intersectHud(origin, dir) : null;
      const hovered = hit ? hitTest(controls, hit.u, hit.v) : null;
      let dwellProgress = 0;
      if (hovered && !hovered.disabled) {
        lastInteraction = now;
        if (hovered.id !== gazeTargetId) {
          gazeTargetId = hovered.id;
          gazeStart = now;
          gazeConsumed = false;
        } else if (!gazeConsumed) {
          const elapsed = now - gazeStart;
          dwellProgress = clamp(elapsed / 850, 0, 1);
          if (elapsed >= 850) {
            gazeConsumed = true;
            triggerControl(hovered, hit.u, controls);
          }
        }
      } else {
        gazeTargetId = null;
        gazeConsumed = false;
      }
      if (hit) {
        bestPointer = { u: hit.u, v: hit.v, hit: hovered, isGaze: true, dwellProgress };
      }
    } else {
      gazeTargetId = null;
      gazeConsumed = false;
    }

    if (bestPointer && !bestPointer.isGaze) lastInteraction = now;

    if (visible && !state.paused && !activeDrag && !bestPointer?.hit && !settingsOpen && now - lastInteraction > 4500) {
      hideHud();
    }

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const targetOpacity = visible ? 1 : 0;
    if (reducedMotion) opacity = targetOpacity;
    else opacity += (targetOpacity - opacity) * 0.25;
    if (Math.abs(opacity - targetOpacity) < 0.01) opacity = targetOpacity;

    pointer = bestPointer;
    const hovered = pointer?.hit ?? null;
    const drawKey = [
      visible,
      settingsOpen,
      Math.floor(state.currentTime * 4),
      Math.floor(state.duration || 0),
      state.paused,
      state.muted,
      Math.round(state.volume * 100),
      state.playbackRate,
      state.projection,
      state.stereo,
      Math.round(state.screenScale * 100),
      state.screenDistance.toFixed(1),
      state.statusText,
      hasControllers,
      hovered?.id ?? '',
      pointer ? Math.round(pointer.u / 2) : -1,
      pointer ? Math.round(pointer.v / 2) : -1,
      pointer ? Math.round(pointer.dwellProgress * 20) : 0,
      activeDrag ?? '',
    ].join('|');

    let textureDirty = false;
    if (opacity > 0.01 && (dirty || drawKey !== lastDrawKey)) {
      draw({ ...state, hasControllers }, controls, hovered);
      lastDrawKey = drawKey;
      dirty = false;
      textureDirty = true;
    }

    return {
      canvas,
      textureDirty,
      opacity,
      rays,
      hudCenter: HUD_CENTER,
      hudWidth: HUD_WORLD_W,
      hudHeight: HUD_WORLD_H,
      hudTilt: HUD_TILT,
    };
  }

  return {
    wake,
    toggleVisible,
    markDirty() { dirty = true; },
    isVisible() { return visible; },
    update,
  };
}
