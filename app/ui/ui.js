'use strict';

const $ = id => document.getElementById(id);
const api = window.macrift;
const nav = [...document.querySelectorAll('[data-page]')];
const views = [...document.querySelectorAll('[data-view]')];
let current;
let formChanged = false;
const calibration = setupCalibration(api, act);

for (const tab of nav) {
  tab.addEventListener('click', () => {
    for (const other of nav) other.removeAttribute('aria-current');
    tab.setAttribute('aria-current', 'page');
    $('section-title').textContent = tab.textContent.trim();
    for (const view of views) view.hidden = view.id !== tab.dataset.page;
    window.scrollTo(0, 0);
    calibration.update(current);
    if (tab.dataset.page === 'calibration') void calibration.poll();
  });
}

function update(state) {
  if (!state) return;
  current = state;
  const { usb, display, ready, running, usbInitialized, controllers, positional, settings, busy, steam, pcBundled, chrome, browser } = state;
  document.documentElement.dataset.theme = settings.theme;
  const themeLabel = 'Switch to ' + (settings.theme === 'light' ? 'dark' : 'light') + ' mode';
  $('theme').setAttribute('aria-label', themeLabel);
  $('theme').title = themeLabel;
  $('theme').querySelector('use').setAttribute('href', '../generated/icons.svg#' + (settings.theme === 'dark' ? 'light_mode' : 'dark_mode'));
  $('service-dot').dataset.on = ready;
  const mode = state.displayMode;
  let phase = 'Service stopped';
  if (ready) phase = 'Headset ready';
  else if (running) {
    if (!usbInitialized) phase = usb.headset ? 'Initializing Rift USB' : 'Waiting for Rift USB';
    else if (mode?.width) phase = 'Waiting for head tracking';
    else phase = display.enabled ? 'Waiting for HDMI' : 'Display setup required';
  }
  $('service-label').textContent = phase;
  $('service').querySelector('span').textContent = busy === 'start' ? 'Starting…' : busy === 'stop' ? 'Stopping…' : running ? 'Stop headset' : 'Start headset';
  $('service').querySelector('use').setAttribute('href', '../generated/icons.svg#' + (running ? 'stop' : 'play_arrow'));
  $('service').disabled = Boolean(busy);
  $('recenter').disabled = !ready || Boolean(busy);
  $('refresh').disabled = Boolean(busy);
  $('usb-state').textContent = usbInitialized || usb.headset
    ? 'Connected' : usb.headset === null ? 'Checking…' : 'Disconnected';
  $('display-state').textContent = mode?.width
    ? mode.width + ' × ' + mode.height + (mode.hz ? ' · ' + Number(mode.hz.toFixed(1)) + ' Hz' : '')
    : running && usbInitialized ? (display.enabled ? 'Waiting for HDMI' : 'Override required') : 'Waiting for headset USB';
  $('sensor-state').textContent = usb.sensors === null ? 'Checking…' : usb.sensors === 0 ? 'None detected'
    : usb.sensors + (positional ? ' tracking' : ' connected');
  $('controller-state').textContent = ready ? (controllers === 0 ? 'None tracking' : controllers + ' of 2 tracking') : 'Waiting for service';
  $('enable-display').hidden = display.enabled;
  $('enable-display').disabled = Boolean(busy);
  const connection = state.adapterRequired
    ? 'This Mac uses USB-C to HDMI. An adapter may detect the Rift while leaving its panel dark.'
    : 'Connect the Rift to built-in HDMI and USB 3.';
  $('display-hint').textContent = connection + (display.enabled ? '' : ' Enable the macOS display override once.');
  $('restore-display').hidden = !display.owned;
  $('restore-display').disabled = Boolean(busy);
  $('override-state').textContent = display.enabled ? 'Enabled for the Oculus Rift CV1.' : 'The Rift is hidden until an override is applied.';
  $('setup-extension').disabled = Boolean(busy) || !chrome;
  $('open-web').disabled = Boolean(busy) || !ready || !chrome;
  $('browser-state').textContent = state.extension || browser || (!chrome ? 'Install Google Chrome in Applications.' : !ready ? 'Start the headset to use Chrome VR.' : '');
  $('steam-state').textContent = !pcBundled ? 'The Windows runtime is missing from this build.'
    : !steam.available ? 'Set up Windows Steam in MetalSharp to continue.'
    : !steam.installed ? 'Install SteamVR in MetalSharp’s Windows Steam.'
    : !steam.initialized ? 'Launch SteamVR once in MetalSharp, then quit it.'
    : 'Configure the driver, then restart Windows Steam before launching SteamVR.';
  $('steam-setup').disabled = Boolean(busy) || !steam.initialized || !pcBundled;
  $('steam-open').disabled = Boolean(busy) || !steam.initialized || !ready || !pcBundled;
  $('steam-game').disabled = $('steam-open').disabled;
  if (!formChanged) {
    $('ipd').value = settings.ipd;
    $('grid').checked = settings.grid;
    $('verbose').checked = settings.verbose;
    $('home-appearance').value = settings.homeHands ? 'hands' : 'touch';
  }
  $('save').disabled = Boolean(busy);
  $('desktop-screen-access').disabled = $('desktop-control-access').disabled = Boolean(busy);
  const log = $('log');
  const atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
  if (state.log && log.textContent !== state.log) {
    log.textContent = state.log;
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
  $('copy-log').disabled = Boolean(busy) || !state.log;
  $('notice').hidden = !state.message;
  $('notice').textContent = state.message ? (state.error ? 'Error. ' : '') + state.message : '';
  calibration.update(state);
}

async function act(name, value) {
  if (!api) return;
  update(await api.action(name, value));
}
$('service').onclick = () => void act(current?.running ? 'stop' : 'start');
$('recenter').onclick = () => void act('recenter');
$('refresh').onclick = () => void act('refresh');
$('theme').onclick = () => void act('theme', current?.settings.theme === 'dark' ? 'light' : 'dark');
$('enable-display').onclick = () => void act('display', true);
$('restore-display').onclick = () => void act('display', false);
$('copy-log').onclick = () => void act('copy-log');
$('metalsharp').onclick = () => void act('metalsharp');
$('steam-setup').onclick = () => void act('steam-setup');
$('steam-open').onclick = () => void act('steam-launch', 'steamvr');
$('steam-form').onsubmit = event => { event.preventDefault(); void act('steam-launch', $('steam-id').value); };
$('setup-extension').onclick = () => void act('chrome-extension');
$('open-web').onclick = () => void act('chrome');
$('desktop-screen-access').onclick = () => void act('desktop-permission', 'screen');
$('desktop-control-access').onclick = () => void act('desktop-permission', 'control');
$('settings-form').oninput = () => { formChanged = true; };
$('settings-form').onsubmit = event => {
  event.preventDefault();
  void act('preferences', { ipd: $('ipd').value, grid: $('grid').checked, verbose: $('verbose').checked,
    homeHands: $('home-appearance').value === 'hands' });
};

if (api) {
  api.listen(update);
  void api.status().then(update);
}
