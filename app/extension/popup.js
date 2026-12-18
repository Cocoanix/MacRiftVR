const button = document.getElementById('toggle');
const disableButton = document.getElementById('disable');
const status = document.getElementById('status');
const site = document.getElementById('site');

function sitePattern(url) {
  if (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    // Chrome host patterns scope access to a host across its ports.
    return url.protocol + '//' + url.hostname + '/*';
  }
  return null;
}

function collectEmbeddedFrameUrls() {
  const xrToken = /\bxr(?:-spatial-tracking)?\b/i;
  const urls = [];
  const inspectDoc = doc => {
    for (const frame of doc.querySelectorAll('iframe')) {
      const allow = frame.getAttribute('allow') || '';
      const src = frame.getAttribute('src') || frame.src;
      if (src && xrToken.test(allow)) urls.push(src);
    }
  };
  inspectDoc(document);
  for (const el of document.querySelectorAll('[data-iframe]')) {
    const raw = el.getAttribute('data-iframe');
    if (!raw) continue;
    try {
      inspectDoc(new DOMParser().parseFromString(raw, 'text/html'));
    } catch {}
  }
  return urls;
}

async function discoverEmbeddedOrigins(tabId, baseUrl, topOrigin) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: collectEmbeddedFrameUrls,
    });
    const origins = new Set();
    for (const entry of results) {
      for (const raw of entry.result || []) {
        try {
          const pattern = sitePattern(new URL(raw, baseUrl));
          if (pattern && pattern !== topOrigin) origins.add(pattern);
        } catch {}
      }
    }
    return [...origins];
  } catch {
    return [];
  }
}

async function isOriginEnabled(origin) {
  const ids = ['relay-' + origin, 'page-' + origin];
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids });
  return existing.length === 2 && await chrome.permissions.contains({ origins: [origin] });
}

async function enableOrigins(origins) {
  if (!origins.length) return true;
  if (!await chrome.permissions.request({ origins })) return false;
  const ids = origins.flatMap(origin => ['relay-' + origin, 'page-' + origin]);
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (existing.length) {
    await chrome.scripting.unregisterContentScripts({ ids: existing.map(script => script.id) });
  }
  const scripts = origins.flatMap(origin => {
    const scope = { matches: [origin], allFrames: true, runAt: 'document_start' };
    return [
      { ...scope, id: 'relay-' + origin, js: ['relay.js'], world: 'ISOLATED' },
      { ...scope, id: 'page-' + origin, js: ['page.js'], world: 'MAIN' },
    ];
  });
  await chrome.scripting.registerContentScripts(scripts);
  return true;
}

async function disableOrigin(origin, hostname) {
  const ids = ['relay-' + origin, 'page-' + origin];
  await chrome.scripting.unregisterContentScripts({ ids });
  await chrome.runtime.sendMessage({ type: 'site-disabled', origin });
  // The loopback permission also serves the MacRiftVR connection.
  if (hostname !== '127.0.0.1') await chrome.permissions.remove({ origins: [origin] });
}

function hostLabel(origin) {
  try {
    return new URL(origin.replace(/\/\*$/, '')).hostname;
  } catch {
    return origin;
  }
}

async function setup() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url ? new URL(tab.url) : null;
  const topOrigin = url && sitePattern(url);
  if (!topOrigin || !tab.id) {
    status.textContent = 'Open an HTTPS page or a local WebXR demo.';
    return;
  }
  const embeddedOrigins = await discoverEmbeddedOrigins(tab.id, url.href, topOrigin);
  const topEnabled = await isOriginEnabled(topOrigin);
  const missingEmbeds = [];
  for (const origin of embeddedOrigins) {
    if (!await isOriginEnabled(origin)) missingEmbeds.push(origin);
  }

  site.textContent = url.hostname;
  site.hidden = false;

  const setBusy = busy => {
    button.disabled = busy;
    disableButton.disabled = busy;
  };

  if (!topEnabled) {
    const toEnable = [topOrigin, ...missingEmbeds];
    status.textContent = missingEmbeds.length
      ? 'Allow access to this site and its embedded VR frame (' + missingEmbeds.map(hostLabel).join(', ') + ').'
      : 'Allow access to use WebXR or watch video in the Rift.';
    button.textContent = 'Enable Rift on this site';
    button.hidden = false;
    button.onclick = async () => {
      setBusy(true);
      try {
        if (!await enableOrigins(toEnable)) {
          status.textContent = 'Chrome needs access to this site to use the Rift.';
          return;
        }
        await chrome.tabs.reload(tab.id);
        window.close();
      } catch (error) {
        status.textContent = error.message || 'Chrome could not change access to this site.';
      } finally {
        setBusy(false);
      }
    };
    return;
  }

  if (missingEmbeds.length) {
    status.textContent = 'Allow access to the embedded VR frame (' + missingEmbeds.map(hostLabel).join(', ') + ') to use the Rift.';
    button.textContent = 'Enable embedded VR frame';
    button.hidden = false;
    button.onclick = async () => {
      setBusy(true);
      try {
        if (!await enableOrigins(missingEmbeds)) {
          status.textContent = 'Chrome needs access to the embedded VR frame to use the Rift.';
          return;
        }
        await chrome.tabs.reload(tab.id);
        window.close();
      } catch (error) {
        status.textContent = error.message || 'Chrome could not change access to this site.';
      } finally {
        setBusy(false);
      }
    };
    disableButton.textContent = 'Disable Rift on this site';
    disableButton.hidden = false;
    disableButton.onclick = async () => {
      setBusy(true);
      try {
        await disableOrigin(topOrigin, url.hostname);
        await chrome.tabs.reload(tab.id);
        window.close();
      } catch (error) {
        status.textContent = error.message || 'Chrome could not change access to this site.';
      } finally {
        setBusy(false);
      }
    };
    return;
  }

  status.textContent = 'With the headset running, use Enter VR or Watch in Rift on this site.';
  button.textContent = 'Disable Rift on this site';
  button.hidden = false;
  button.onclick = async () => {
    setBusy(true);
    try {
      await disableOrigin(topOrigin, url.hostname);
      await chrome.tabs.reload(tab.id);
      window.close();
    } catch (error) {
      status.textContent = error.message || 'Chrome could not change access to this site.';
    } finally {
      setBusy(false);
    }
  };
}

setup().catch(error => { status.textContent = error.message; });
