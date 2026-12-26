// Service worker: opens the side panel, runs the content script in every frame
// of the active tab, and types real keystrokes through chrome.debugger when a
// page refuses the normal fill.

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup?.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

async function ensureContentScript(tabId) {
  // Pages opened before the extension was installed or reloaded have no
  // content script yet. Inject it where it is missing.
  const probe = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => !!(window.__eaf && window.__eaf.version),
  }).catch(() => []);
  if (probe.length && probe.every((r) => r.result)) return;
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/content.js'] }).catch(() => {});
}

async function scanTab(tabId) {
  await ensureContentScript(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => (window.__eaf ? window.__eaf.scan() : null),
  });
  return results
    .filter((r) => r.result && r.result.fields && r.result.fields.length)
    .map((r) => ({ frameId: r.frameId, ...r.result }));
}

async function inFrame(tabId, frameId, func, args = []) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func, args });
  return r ? r.result : undefined;
}

async function fillFrame(tabId, frameId, items, opts) {
  return inFrame(tabId, frameId, (items, opts) => window.__eaf.fill(items, opts), [items, opts]);
}

// ---- trusted typing through the Chrome DevTools protocol ----
// Shows Chrome's "started debugging this browser" bar while attached.
async function typeTrusted(tabId, frameId, items) {
  const has = await chrome.permissions.contains({ permissions: ['debugger'] });
  if (!has) throw new Error('needs-debugger-permission');
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  const out = [];
  try {
    for (const item of items) {
      const ok = await inFrame(tabId, frameId, (fid) => window.__eaf.focusForTyping(fid), [item.fid]);
      if (!ok) { out.push({ fid: item.fid, status: 'missing' }); continue; }
      // select-all then delete what is there
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      for (const ch of String(item.value)) {
        await chrome.debugger.sendCommand(target, 'Input.insertText', { text: ch });
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 40));
      }
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      const value = await inFrame(tabId, frameId, (fid) => window.__eaf.readValue(fid), [item.fid]);
      out.push({ fid: item.fid, status: String(value) === String(item.value) ? 'filled' : 'rejected', via: 'keystrokes' });
    }
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
  return out;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const run = async () => {
    switch (msg.type) {
      case 'eaf:scan':
        return scanTab(msg.tabId);
      case 'eaf:fill':
        return fillFrame(msg.tabId, msg.frameId, msg.items, msg.opts || {});
      case 'eaf:fill-trusted':
        return typeTrusted(msg.tabId, msg.frameId, msg.items);
      case 'eaf:undo':
        return inFrame(msg.tabId, msg.frameId, () => window.__eaf.undo());
      case 'eaf:clear-highlights':
        await ensureContentScript(msg.tabId);
        return chrome.scripting.executeScript({ target: { tabId: msg.tabId, allFrames: true }, func: () => window.__eaf && window.__eaf.clearHighlights() });
      case 'eaf:read-result': {
        await ensureContentScript(msg.tabId);
        const rs = await chrome.scripting.executeScript({ target: { tabId: msg.tabId, allFrames: true }, func: () => window.__eaf && window.__eaf.readResult() });
        return rs.map((r) => r.result).filter(Boolean);
      }
      case 'eaf:fields-changed':
        // From a content script: tell the side panel which tab changed.
        chrome.runtime.sendMessage({ type: 'eaf:tab-fields-changed', tabId: sender.tab && sender.tab.id, url: msg.url }).catch(() => {});
        return true;
      default:
        return undefined;
    }
  };
  run().then((result) => sendResponse({ ok: true, result }), (e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
  return true;
});
