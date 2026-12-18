const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { app, BrowserWindow, Menu, clipboard, ipcMain, shell } = require('electron');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { existsSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Rift } = require('./rift.cjs');
const { startExtensionBridge } = require('./extension.cjs');
const { findChrome, openChrome, sampleURL, siteURL, videoSampleURL } = require('./chrome.cjs');
const { adapterRequired, displayStatus, setDisplay, usbDevices } = require('./display.cjs');
const { steamStatus, steamAction } = require('./steam.cjs');

const root = join(__dirname, '../..');
const resources = app.isPackaged ? process.resourcesPath : join(root, 'build');
const binary = app.isPackaged ? join(resources, 'native', 'metalvrd') : join(resources, 'native', 'daemon', 'metalvrd');
const pcDirectory = join(resources, 'macrift-pc');
const bridgePath = join(root, 'app/generated/chrome-bridge.js');
const homeAssets = app.isPackaged ? join(resources, 'native', 'home') : join(root, 'app/generated');
// Keep the existing preferences and Chrome profile under the original app name.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const dataDirectory = join(app.getPath('appData'), 'MacRift');
  mkdirSync(dataDirectory, { recursive: true });
  app.setPath('userData', dataDirectory);
}
const extensionDirectory = app.isPackaged ? join(resources, 'chrome-extension') : join(root, 'app/generated/chrome-extension');
const support = app.getPath('userData');
const preferences = join(support, 'preferences.json');
const defaultDesktopView = { zoom: 100, size: 100, border: true };
const defaultSettings = { grid: false, ipd: '', verbose: false, theme: 'dark', homeHands: false, url: sampleURL,
  chromeMode: 'site', room: { eyeHeight: 1.6, width: 0, depth: 0 }, desktopView: defaultDesktopView };
const state = {
  usb: { headset: null, sensors: null }, display: { enabled: false, owned: false },
  ready: false, running: false, usbInitialized: false, controllers: 0, positional: false,
  adapterRequired: null, displayMode: null, captureEndsAt: 0,
  steam: {}, pcBundled: existsSync(join(pcDirectory, 'bin', 'metalvr')), chrome: false, browser: '', extension: '',
  settings: { ...defaultSettings }, log: '', busy: '', message: '', error: false,
};
let window;
let chrome;
let extension;
let updateTimer;
let pollTimer;
let homeTimer;
let pollingHome = false;
let pendingHomeLaunch = 0;
let refreshing;
let quitting = false;
let allowQuit = false;
let roomCapture;
let settingsWrite = Promise.resolve();

async function pollHomeLaunch() {
  if (!service.running || !state.ready || state.busy || pollingHome || quitting) return;
  pollingHome = true;
  try {
    const update = await service.homeUpdate();
    await persistDesktopView(update.desktopView);
    pendingHomeLaunch ||= update.launch;
    if (!pendingHomeLaunch || state.busy || quitting || !service.running) return;
    const video = pendingHomeLaunch === 2;
    pendingHomeLaunch = 0;
    await executeAction('chrome', { url: video ? videoSampleURL : sampleURL, mode: video ? 'video' : 'site', fromHome: true });
  } catch {
    // The service can disconnect while a command is being polled.
  } finally { pollingHome = false; }
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { window?.show(); window?.focus(); });

function publish() {
  if (updateTimer) return;
  updateTimer = setTimeout(() => {
    updateTimer = null;
    if (window && !window.isDestroyed()) window.webContents.send('macrift:update', state);
  }, 50);
}

function log(message) {
  state.log = (state.log + message).slice(-60000);
  publish();
}

function notice(message = '', error = false) {
  state.message = message;
  state.error = error;
  publish();
}

const service = new Rift(binary, log, (code, signal) => {
  state.running = state.ready = state.usbInitialized = state.positional = false;
  state.controllers = 0;
  pendingHomeLaunch = 0;
  void extension?.end();
  if (code && !quitting) notice('The headset service stopped. Check Diagnostics for details.', true);
  if (signal && signal !== 'SIGTERM' && !quitting) log('Headset service stopped with ' + signal + '.\n');
  publish();
}, homeAssets);

async function closeChrome() {
  const existing = chrome;
  chrome = undefined;
  state.browser = '';
  if (existing) await existing.context.close();
}

async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const [usb, display, track, steam, chromePath] = await Promise.allSettled([
      usbDevices(), displayStatus(), service.running ? service.pose() : null, steamStatus(), findChrome(),
    ]);
    if (usb.status === 'fulfilled') state.usb = usb.value;
    if (display.status === 'fulfilled') state.display = display.value;
    if (steam.status === 'fulfilled') state.steam = steam.value;
    if (chromePath.status === 'fulfilled') state.chrome = Boolean(chromePath.value);
    const snapshot = track.status === 'fulfilled' ? track.value : null;
    state.running = service.running;
    state.usbInitialized = Boolean(state.running && snapshot?.usbInitialized && state.usb.headset !== false);
    state.displayMode = state.usbInitialized ? snapshot?.display : null;
    state.ready = Boolean(snapshot?.ready && state.usbInitialized);
    state.positional = Boolean(snapshot?.positional && state.ready);
    state.controllers = state.ready ? snapshot.controllers.filter(hand => hand.flags & 2).length : 0;
    publish();
  })().finally(() => { refreshing = undefined; });
  return refreshing;
}

function saveSettings(patch) {
  const write = settingsWrite.then(async () => {
    const change = typeof patch === 'function' ? patch(state.settings) : patch;
    if (!change) return;
    const updated = { ...state.settings, ...change };
    const draft = preferences + '.tmp';
    await mkdir(support, { recursive: true });
    await writeFile(draft, JSON.stringify(updated, null, 2) + '\n');
    await rename(draft, preferences);
    state.settings = updated;
  });
  settingsWrite = write.catch(() => {});
  return write;
}

function normalizedDesktopView(value) {
  const percent = (number, min, max) => Number.isInteger(number) && number >= min && number <= max && number % 25 === 0;
  return {
    zoom: percent(value?.zoom, 100, 200) ? value.zoom : defaultDesktopView.zoom,
    size: percent(value?.size, 75, 150) ? value.size : defaultDesktopView.size,
    border: typeof value?.border === 'boolean' ? value.border : defaultDesktopView.border,
  };
}

async function persistDesktopView(value) {
  if (!value) return;
  const view = normalizedDesktopView(value);
  try {
    await saveSettings(({ desktopView }) =>
      view.zoom !== desktopView.zoom || view.size !== desktopView.size || view.border !== desktopView.border
        ? { desktopView: view } : null);
  } catch (error) {
    log('Desktop view could not be saved. ' + error.message + '\n');
  }
}

async function stopService() {
  if (service.running) {
    const update = await service.homeUpdate().catch(() => null);
    await persistDesktopView(update?.desktopView);
  }
  await settingsWrite;
  await service.stop();
}

function normalizedIpd(value) {
  if (value === '') return '';
  const mm = Number(value);
  if (!Number.isFinite(mm) || mm < 50 || mm > 80) throw new Error('Enter an IPD between 50 and 80 mm, or leave it empty.');
  return String(mm);
}

function normalizedRoom(value) {
  const eyeHeight = Number(value?.eyeHeight) / 100;
  const width = Number(value?.width || 0);
  const depth = Number(value?.depth || 0);
  const hasDimensions = width >= 0.5 && width <= 10 && depth >= 0.5 && depth <= 10;
  if (!(eyeHeight >= 0.4 && eyeHeight <= 2.4)) throw new Error('Enter eye height between 40 and 240 cm.');
  if (!hasDimensions && (width !== 0 || depth !== 0)) throw new Error('Enter both play-area dimensions between 0.5 and 10 m, or leave both empty.');
  return { eyeHeight, width, depth };
}

async function requireIdleVr() {
  if (chrome || extension?.presenting || await isSteamVRRunning()) throw new Error('Close the MacRiftVR Chrome session and quit SteamVR before calibrating.');
}

async function captureRoom(value) {
  const room = normalizedRoom(value);
  await requireIdleVr();
  if (!service.running || !(await service.pose()).ready) throw new Error('Start the headset before capturing room setup.');
  if (!(await service.calibration()).head) throw new Error('Put the Rift where the sensors can see it before capturing the room.');
  roomCapture = new AbortController();
  state.captureEndsAt = Date.now() + 5000;
  publish();
  try {
    await delay(5000, undefined, { signal: roomCapture.signal });
    if (!(await service.captureRoom(room)).ok) {
      throw new Error('Room capture needs a ready Rift in view of the sensors. Check tracking and try again.');
    }
    try {
      await saveSettings({ room });
      notice('Room captured. Your measurements were saved.');
    } catch (error) {
      log(error.message + '\n');
      notice('Room captured for this session. Your measurements could not be saved.', true);
    }
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
    notice('Room capture canceled.');
  } finally {
    roomCapture = undefined;
    state.captureEndsAt = 0;
  }
}

async function action(name, value) {
  switch (name) {
    case 'refresh': await refresh(); break;
    case 'start':
      if (!existsSync(binary)) throw new Error('The headset service is missing from this build.');
      await service.start(state.settings);
      notice('Headset service started.');
      break;
    case 'stop':
      await closeChrome();
      await extension?.end();
      await stopService();
      notice('Headset service stopped.');
      break;
    case 'calibration-rescan':
      await requireIdleVr();
      if (!service.running) throw new Error('Start the headset before recalibrating sensors.');
      await stopService();
      await service.start(state.settings);
      notice('Sensor setup restarted. Move the headset slowly where each sensor can see it.');
      break;
    case 'calibration-room':
      await captureRoom(value);
      break;
    case 'calibration-grid':
      await requireIdleVr();
      if (!(await service.grid(Boolean(value))).ok) throw new Error('Start the headset to show the lens grid.');
      break;
    case 'calibration-vibrate': {
      await requireIdleVr();
      if (!['left', 'right'].includes(value)) throw new Error('Choose a Touch controller.');
      const { hands } = await service.calibration();
      const index = Number(value === 'right');
      if (!hands[index].connected) throw new Error('Wake this Touch controller first.');
      if (!await service.haptic({ hand: value, intensity: 0.65, duration: 250 })) throw new Error('The headset could not send haptics.');
      break;
    }
    case 'recenter':
      await service.recenter();
      notice('Headset view recentered.');
      break;
    case 'display':
      await setDisplay(Boolean(value));
      notice('Unplug and reconnect the Rift’s HDMI cable to apply the change.');
      break;
    case 'chrome-extension': {
      const executablePath = await findChrome();
      if (!executablePath) throw new Error('Install Google Chrome in Applications to use Chrome VR.');
      if (!existsSync(join(extensionDirectory, 'manifest.json'))) throw new Error('The Chrome extension is missing from this build.');
      await promisify(execFile)('/usr/bin/open', ['-a', join(executablePath, '../../..'), 'chrome://extensions/']);
      clipboard.writeText(extensionDirectory);
      shell.showItemInFolder(extensionDirectory);
      notice('Extension folder path copied. In Chrome, turn on Developer mode and choose Load unpacked.');
      break;
    }
    case 'chrome': {
      const executablePath = await findChrome();
      if (!executablePath) throw new Error('Install Google Chrome in Applications to use Chrome VR.');
      if (!service.running || !(await service.pose()).ready) throw new Error('Start the service and wait for the headset display to come online.');
      if (await isSteamVRRunning()) throw new Error('Quit SteamVR before opening Chrome VR.');
      if (chrome && chrome.context.pages().length > 0 && !value?.url) {
        await chrome.context.pages().at(-1)?.bringToFront().catch(() => {});
        break;
      }
      const url = value?.url ? siteURL(String(value.url).trim()) : null;
      if (value?.fromHome && url && chrome && chrome.context.pages().length > 0) {
        await chrome.openSample(url, value.mode === 'video');
        break;
      }
      const video = value?.fromHome ? 'auto' : value?.mode === 'video' ? true : value?.mode === 'site' ? false : 'auto';
      await extension?.end();
      await closeChrome();
      state.browser = 'Opening Chrome…';
      publish();
      try {
        chrome = await openChrome({
          executablePath, profile: join(support, 'Chrome VR'), bridgePath, url, rift: service, video,
          onStatus(status) { state.browser = status; publish(); },
        });
        const opened = chrome;
        opened.context.once('close', () => { if (chrome === opened) chrome = undefined; });
      } catch (error) {
        state.browser = '';
        throw error;
      }
      break;
    }
    case 'chrome-close': await closeChrome(); break;
    case 'desktop-permission': {
      if (value !== 'screen' && value !== 'control') throw new Error('Choose a desktop permission.');
      const pane = value === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility';
      notice('Follow the macOS prompt to grant access.');
      execFile(binary, ['--macrift-desktop-permission', value], error => {
        if (error?.code === 1) {
          notice('Allow this MacRiftVR build in Privacy & Security. If it is already listed, re-enable access, then quit and reopen MacRiftVR.');
          void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' + pane)
            .catch(() => notice('Open Privacy & Security in System Settings to grant access.', true));
        }
        else if (error) notice('The desktop permission request could not start.', true);
        else notice('macOS allows this build. If Desktop is still blocked, quit and reopen MacRiftVR to refresh the headset service.');
      });
      break;
    }
    case 'preferences':
      if (!value || typeof value !== 'object') throw new Error('Settings are missing.');
      await saveSettings({ grid: Boolean(value.grid), verbose: Boolean(value.verbose), ipd: normalizedIpd(value.ipd),
        homeHands: Boolean(value.homeHands) });
      if (service.running) {
        const applied = await service.homeHands(state.settings.homeHands).catch(() => null);
        notice(applied?.ok
          ? 'Controller appearance updated. Lens override, start-up grid, and logging apply after restart.'
          : 'Settings saved. They apply the next time the service starts.');
      } else notice('Settings saved.');
      break;
    case 'theme': await saveSettings({ theme: value === 'light' ? 'light' : 'dark' }); break;
    case 'copy-log': clipboard.writeText(state.log); notice('Diagnostics copied.'); break;
    case 'metalsharp': await shell.openExternal('https://metalsharpmac.com/metalvr'); break;
    case 'steam-setup':
      log(await steamAction('setup', pcDirectory, support));
      notice('SteamVR setup saved. Restart Windows Steam in MetalSharp.');
      break;
    case 'steam-launch':
      if (!service.running || !(await service.pose()).ready) throw new Error('Start the service and wait for the headset display to come online.');
      await closeChrome();
      await extension?.end();
      log(await steamAction(String(value), pcDirectory, support));
      notice('Launch requested in Steam.');
      break;
    default: throw new Error('Unknown MacRiftVR action.');
  }
}

async function executeAction(name, value) {
  if (state.busy || quitting) return state;
  state.busy = name;
  notice();
  try { await action(name, value); }
  catch (error) {
    log((error.stderr || error.message).trim() + '\n');
    notice(error.stderr?.trim().split('\n').at(-1) || error.message, true);
  } finally { state.busy = ''; }
  await refresh();
  return state;
}

async function isSteamVRRunning() {
  return new Promise(resolve => execFile('/usr/bin/pgrep', ['-f', 'vrserver\\.exe'], error => resolve(!error)));
}

function createWindow() {
  window = new BrowserWindow({
    title: 'MacRiftVR', width: 1130, height: 800, minWidth: 350, minHeight: 370,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 17 },
    backgroundColor: state.settings.theme === 'light' ? '#ffffff' : '#000000',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('closed', () => { window = undefined; });
  void window.loadFile(join(root, 'app/ui/index.html'));
}

app.whenReady().then(async () => {
  await mkdir(support, { recursive: true });
  try {
    const saved = JSON.parse(await readFile(preferences, 'utf8'));
    state.settings = { ...defaultSettings, ...saved };
    state.settings.desktopView = normalizedDesktopView(saved.desktopView);
    try {
      const room = saved.room;
      state.settings.room = room
        ? normalizedRoom({ eyeHeight: room.eyeHeight * 100, width: room.width, depth: room.depth })
        : defaultSettings.room;
    } catch { state.settings.room = defaultSettings.room; }
  } catch (error) {
    if (error.code !== 'ENOENT') log('Preferences could not be read. Using defaults.\n');
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  ipcMain.handle('macrift:status', event => event.sender === window?.webContents ? state : null);
  ipcMain.handle('macrift:calibration', async event => {
    if (event.sender !== window?.webContents || quitting || !service.running) return null;
    return service.calibration().catch(() => null);
  });
  ipcMain.handle('macrift:action', async (event, name, value) => {
    if (event.sender !== window?.webContents || quitting) return state;
    if (name === 'calibration-cancel') {
      roomCapture?.abort();
      return state;
    }
    return executeAction(name, value);
  });
  try {
    extension = await startExtensionBridge({
      directory: extensionDirectory,
      rift: service,
      available: () => !quitting && !chrome && !state.busy,
      canBegin: async () => !await isSteamVRRunning(),
      onStatus(status) { state.extension = status; publish(); },
    });
  } catch (error) {
    state.extension = 'Chrome extension connection unavailable. Check Diagnostics for details.';
    log(error.message + '\n');
  }
  createWindow();
  void adapterRequired().then(required => { state.adapterRequired = required; publish(); }).catch(() => {});
  void refresh();
  pollTimer = setInterval(() => { void refresh(); }, 1800);
  homeTimer = setInterval(() => { void pollHomeLaunch(); }, 500);
});
app.on('activate', () => { if (!window && !quitting) createWindow(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (allowQuit) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  clearInterval(pollTimer);
  clearInterval(homeTimer);
  roomCapture?.abort();
  void Promise.allSettled([closeChrome(), extension?.close()]).then(stopService).finally(() => {
    allowQuit = true;
    app.quit();
  });
});
