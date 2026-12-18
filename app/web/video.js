import { videoIcons } from '../generated/video-assets.js';
import { createVideoHud, ensureCocoanixFont, formatTime } from './video-hud.js';
import { videoRenderer } from './video-renderer.js';

const formats = ['Flat screen', '180° equirectangular', '360° equirectangular', '360° cubemap (EAC)', '180° circular fisheye'];
const layouts = [
  ['mono', 'Mono'],
  ['lr', 'Side by side (left first)'],
  ['rl', 'Side by side (right first)'],
  ['tb', 'Top and bottom (left on top)'],
  ['bt', 'Top and bottom (right on top)'],
];

function currentVideo(root = document) {
  function candidates(container) {
    const videos = [...container.querySelectorAll('video')];
    for (const element of container.querySelectorAll('*')) {
      if (element.shadowRoot) videos.push(...candidates(element.shadowRoot));
      if (element.tagName === 'IFRAME' && element.contentDocument) videos.push(...candidates(element.contentDocument));
    }
    return videos.filter(video => video.currentSrc || video.src || video.srcObject || video.querySelector('source[src]'));
  }
  function size(video) {
    const rect = video.getBoundingClientRect();
    return rect.width * rect.height || video.videoWidth * video.videoHeight / 100;
  }
  const videos = candidates(root);
  return videos.reduce((best, video) => {
    if (!best) return video;
    const playing = !video.paused && !video.ended;
    const bestPlaying = !best.paused && !best.ended;
    if (playing !== bestPlaying) return playing ? video : best;
    return size(video) > size(best) ? video : best;
  }, null);
}

const styles = `
  :host {
    all: initial; position: fixed; z-index: 2147483647;
    right: 16px; bottom: 20px; max-width: calc(100vw - 32px);
    color-scheme: dark; font: 700 15px/1.45 MacRiftRoboto, system-ui, sans-serif; color: #fff;
  }
  :host([hidden]) { display: none !important; }
  [hidden] { display: none !important; }
  * { box-sizing: border-box; }
  button, select { font: inherit; color: inherit; }
  svg { width: 20px; height: 20px; flex: none; fill: currentColor; }
  button {
    min-height: 44px; min-width: 44px; cursor: pointer; border: 1px solid transparent;
    border-radius: 999px; background: #1c1c1c; padding: 8px 16px;
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    transition: background 130ms ease, color 130ms ease, opacity 130ms ease;
  }
  button:hover:not(:disabled) { background: #292929; }
  button:active:not(:disabled) { opacity: 0.73; }
  button:focus-visible, select:focus-visible { outline: 2px solid #cbb6ff; outline-offset: 3px; }
  button:disabled { opacity: 0.55; cursor: default; }
  .icon-btn { padding: 0; width: 44px; height: 44px; background: transparent; border-color: #242424; }
  .icon-btn:hover:not(:disabled) { background: #1c1c1c; }
  #toggle { background: #000; border-color: #5d5d5d; padding: 8px 16px; }
  #toggle:hover { background: #1c1c1c; }
  #toggle svg { color: #cbb6ff; }
  #watch { background: #cbb6ff; color: #000; }
  #watch:hover:not(:disabled) { background: #e0d2ff; }
  select {
    width: 100%; height: 44px; cursor: pointer; border: 1px solid #5d5d5d;
    border-radius: 9px; background: #000; padding: 0 12px;
  }
  select:hover { border-color: #8a8a8a; }
  #panel {
    background: #000; border: 1px solid #242424; border-radius: 12px;
    padding: 16px; width: 324px; max-width: 100%; max-height: calc(100dvh - 32px); overflow: auto;
    display: grid; gap: 12px;
  }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand svg { width: 22px; height: 22px; color: #cbb6ff; }
  h2 { margin: 0; font-size: 17px; letter-spacing: -0.02em; }
  .fields { display: grid; gap: 10px; }
  label { display: grid; gap: 4px; font-size: 14px; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .vr-controls {
    display: grid; gap: 8px; padding-top: 10px; border-top: 1px solid #242424;
  }
  .time-row {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 13px; font-variant-numeric: tabular-nums;
  }
  #status { margin: 0; font-size: 13px; }
  #status:empty { display: none; }
  @media (prefers-reduced-motion: reduce) { button { transition: none; } }
`;

function svgIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('aria-hidden', 'true');
  const d = videoIcons[name];
  if (d) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function installVideoPlayer({ auto = false, localMedia = null } = {}) {
  ensureCocoanixFont();
  const host = document.createElement('div');
  host.id = 'macriftvr-video';
  const shadow = host.attachShadow({ mode: 'open' });
  // Use DOM and CSSOM APIs so the controls can load under a site's Trusted Types policy.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  shadow.adoptedStyleSheets = [sheet];
  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  }
  function button(id, text, iconName, extra = {}) {
    const children = [];
    if (iconName) children.push(svgIcon(iconName));
    if (text) children.push(text);
    return element('button', { id, type: 'button', ...extra }, ...children);
  }

  const projection = element('select', { id: 'projection' });
  const stereo = element('select', { id: 'stereo' });
  formats.forEach((name, index) => projection.add(new Option(name, String(index))));
  layouts.forEach(([value, name]) => stereo.add(new Option(name, value)));
  // The WebXR sample video stores its left eye above its right eye.
  if (location.hostname === 'immersive-web.github.io' &&
      location.pathname === '/webxr-samples/media/video/bbb-sunflower-540p2-1min.webm') {
    stereo.value = 'tb';
  }

  const watch = button('watch', 'Watch in Rift', 'head_mounted_device');
  const stop = button('stop', 'Exit VR', 'logout');
  const hide = button('hide', '', 'close', { class: 'icon-btn', 'aria-label': 'Hide panel', title: 'Hide' });
  const toggle = button('toggle', 'MacRiftVR Video', 'head_mounted_device');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'panel');

  const playBtn = button('play', 'Pause', 'pause');
  const recenterBtn = button('recenter', 'Recenter', 'my_location');
  const hudBtn = button('hud-toggle', 'HUD', 'visibility_off');
  const timeText = element('span', { id: 'time' }, '0:00 / 0:00');
  const rateText = element('span', { id: 'rate' }, '1×');
  const vrControls = element('div', { class: 'vr-controls' },
    element('div', { class: 'time-row' }, timeText, rateText),
    element('div', { class: 'actions' }, playBtn, recenterBtn, hudBtn, stop),
  );
  vrControls.hidden = true;

  const status = element('p', { id: 'status', role: 'status' });
  const panel = element('section', { id: 'panel', 'aria-labelledby': 'title' },
    element('header', {},
      element('div', { class: 'brand' }, svgIcon('head_mounted_device'), element('h2', { id: 'title' }, 'MacRiftVR Video')),
      hide),
    element('div', { class: 'fields' },
      element('label', {}, 'Projection', projection),
      element('label', {}, 'Video layout', stereo)),
    element('div', { class: 'actions' }, watch),
    vrControls,
    status);
  panel.hidden = stop.hidden = true;
  shadow.append(toggle, panel);

  let session;
  let renderer;
  let hud;
  let activeVideo;
  let lastPaused;
  let screenScale = 1.0;
  let screenDistance = 3.0;

  function expand(open) {
    panel.hidden = !open;
    toggle.hidden = open;
    toggle.setAttribute('aria-expanded', String(open));
    (open ? (session ? stop : watch) : toggle).focus();
  }

  function report(error) {
    status.textContent = error.name === 'SecurityError'
      ? 'Chrome blocks access to these video frames. Try the site’s Enter VR button or a direct video link.'
      : error.message;
  }

  function syncPanelControls() {
    if (!activeVideo) return;
    if (lastPaused !== activeVideo.paused) {
      lastPaused = activeVideo.paused;
      playBtn.replaceChildren(svgIcon(lastPaused ? 'play_arrow' : 'pause'), lastPaused ? 'Play' : 'Pause');
    }
    timeText.textContent = `${formatTime(activeVideo.currentTime)} / ${formatTime(activeVideo.duration)}`;
    rateText.textContent = `${Number(activeVideo.playbackRate.toFixed(2))}×`;
  }

  function syncAvailability() {
    if (!auto) return;
    host.hidden = !session && !currentVideo();
  }

  function cleanup() {
    renderer?.dispose();
    renderer = hud = session = activeVideo = lastPaused = undefined;
    watch.disabled = false;
    watch.hidden = false;
    stop.hidden = true;
    vrControls.hidden = true;
    syncAvailability();
  }

  projection.onchange = () => hud?.markDirty();
  stereo.onchange = () => hud?.markDirty();
  playBtn.onclick = () => {
    if (!activeVideo) return;
    if (activeVideo.paused) void activeVideo.play().catch(() => {});
    else activeVideo.pause();
    hud?.markDirty();
    syncPanelControls();
  };
  recenterBtn.onclick = () => renderer?.recenter();
  hudBtn.onclick = () => hud?.toggleVisible();
  toggle.onclick = () => expand(true);
  hide.onclick = () => expand(false);
  stop.onclick = () => { void session?.end(); };

  watch.onclick = async () => {
    if (!navigator.userActivation.isActive || session || watch.disabled) return;
    const video = currentVideo();
    if (!video) {
      status.textContent = 'Start a video on this page first. For an embedded player, try opening its page directly.';
      return;
    }

    watch.disabled = true;
    status.textContent = 'Starting playback…';
    try {
      if (video.currentSrc.startsWith('file:') && localMedia) {
        const proxied = await localMedia(video.currentSrc);
        if (proxied) {
          const wasPaused = video.paused;
          const time = video.currentTime;
          const rate = video.playbackRate;
          video.crossOrigin = 'anonymous';
          video.src = proxied;
          video.load();
          await new Promise((resolve, reject) => {
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) { resolve(); return; }
            const done = () => {
              video.removeEventListener('loadeddata', done);
              video.removeEventListener('canplay', done);
              video.removeEventListener('error', fail);
              resolve();
            };
            const fail = () => {
              video.removeEventListener('loadeddata', done);
              video.removeEventListener('canplay', done);
              video.removeEventListener('error', fail);
              reject(new Error('Chrome could not load this local video.'));
            };
            video.addEventListener('loadeddata', done, { once: true });
            video.addEventListener('canplay', done, { once: true });
            video.addEventListener('error', fail, { once: true });
          });
          if (Number.isFinite(time) && time > 0) video.currentTime = time;
          video.playbackRate = rate;
          if (!wasPaused) void video.play().catch(() => {});
        }
      }
      renderer = videoRenderer();
      renderer.upload(video);
      activeVideo = video;
      // Call play in the click so Chrome's normal autoplay and audio rules apply.
      const playing = video.play().then(() => true, () => false);
      const xr = await navigator.xr.requestSession('immersive-vr');
      session = xr;
      const events = new AbortController();
      xr.addEventListener('end', () => {
        events.abort();
        cleanup();
        status.textContent = 'VR video ended.';
      }, { once: true });
      stop.hidden = false;
      watch.hidden = true;
      vrControls.hidden = false;
      stop.focus();
      const ref = await xr.requestReferenceSpace('local');
      if (session !== xr) return;
      const layer = new XRWebGLLayer(xr, renderer.gl, { alpha: false, antialias: false, depth: false });
      xr.updateRenderState({ baseLayer: layer });

      function getPlaybackStatus() {
        if (video.ended) return 'Ended';
        if (video.paused) return 'Paused';
        if (video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return 'Buffering…';
        return 'Playing in the Rift';
      }

      function updatePlayback() {
        status.textContent = video.ended ? 'Video ended. Use the headset HUD or site controls to replay.'
          : video.paused ? 'Video paused.'
          : video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ? 'Buffering video…'
          : 'Playing in the Rift.';
        hud?.markDirty();
        syncPanelControls();
      }

      hud = createVideoHud({
        video,
        getState() {
          let bufferedRatio = 0;
          if (Number.isFinite(video.duration) && video.duration > 0 && video.buffered.length > 0) {
            bufferedRatio = Math.min(1, video.buffered.end(video.buffered.length - 1) / video.duration);
          }
          return {
            currentTime: video.currentTime,
            duration: video.duration,
            bufferedRatio,
            paused: video.paused,
            muted: video.muted,
            volume: video.volume,
            playbackRate: video.playbackRate,
            projection: Number(projection.value),
            stereo: stereo.value,
            screenScale,
            screenDistance,
            statusText: getPlaybackStatus(),
          };
        },
        onAction(type, arg) {
          switch (type) {
            case 'togglePlay':
              if (video.paused) void video.play().catch(() => {});
              else video.pause();
              break;
            case 'seek':
              if (Number.isFinite(video.duration)) {
                video.currentTime = Math.max(0, Math.min(video.duration, arg));
              }
              break;
            case 'skip':
              if (Number.isFinite(video.duration)) {
                video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + arg));
              } else {
                video.currentTime = Math.max(0, video.currentTime + arg);
              }
              break;
            case 'speed':
              video.playbackRate = arg;
              break;
            case 'toggleMute':
              video.muted = !video.muted;
              break;
            case 'volume':
              video.volume = Math.max(0, Math.min(1, arg));
              if (video.volume > 0 && video.muted) video.muted = false;
              break;
            case 'volumeDelta':
              video.volume = Math.max(0, Math.min(1, video.volume + arg));
              if (video.volume > 0 && video.muted) video.muted = false;
              break;
            case 'projection':
              projection.value = String(arg);
              break;
            case 'stereo':
              stereo.value = arg;
              break;
            case 'screenScale':
              screenScale = Math.max(0.6, Math.min(1.8, Number((screenScale + arg).toFixed(2))));
              break;
            case 'screenDistance':
              screenDistance = Math.max(1.8, Math.min(5.0, Number((screenDistance + arg).toFixed(1))));
              break;
            case 'recenter':
              renderer?.recenter();
              break;
            case 'exit':
              void xr.end();
              break;
          }
          syncPanelControls();
        },
      });

      for (const event of ['playing', 'pause', 'waiting', 'ended', 'ratechange', 'volumechange', 'seeked']) {
        video.addEventListener(event, updatePlayback, { signal: events.signal });
      }
      updatePlayback();

      let lastSyncSec = -1;
      function tick(time, frame) {
        try {
          if (!video.isConnected) throw new Error('The player changed. Choose Watch in Rift to open the new video.');
          if (video.error) throw new Error('Chrome could not play this video.');
          const pose = frame.getViewerPose(ref);
          if (pose) {
            renderer.upload(video);
            renderer.ensureAnchor(pose);
            const hudFrame = hud.update(frame, ref, renderer.toAnchoredPoint, renderer.toAnchoredDir, pose);
            renderer.render(layer, pose, {
              projection: Number(projection.value),
              stereo: stereo.value,
              screenScale,
              screenDistance,
            }, hudFrame);
            const sec = Math.floor(video.currentTime);
            if (sec !== lastSyncSec) {
              lastSyncSec = sec;
              syncPanelControls();
            }
          }
          xr.requestAnimationFrame(tick);
        } catch (error) {
          void xr.end().catch(() => {}).then(() => report(error));
        }
      }
      xr.requestAnimationFrame(tick);
      void playing.then(ok => {
        if (!ok && session === xr) status.textContent = 'Use the headset HUD or site Play button to resume.';
      });
    } catch (error) {
      if (session) await session.end().catch(() => {});
      cleanup();
      report(error);
    }
  };

  (document.body || document.documentElement).append(host);
  if (auto) {
    syncAvailability();
    let syncTimer;
    const scheduleSync = () => {
      if (syncTimer) return;
      syncTimer = setTimeout(() => { syncTimer = null; syncAvailability(); }, 250);
    };
    for (const type of ['loadedmetadata', 'canplay', 'play', 'emptied']) {
      document.addEventListener(type, syncAvailability, true);
    }
    if (typeof MutationObserver === 'function' && document.documentElement) {
      new MutationObserver(scheduleSync).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['src'],
      });
    }
  }
}
