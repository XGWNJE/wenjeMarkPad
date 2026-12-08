import { discoverSiteIcons, fetchSiteIconData } from './core/icons/SiteIconDiscovery.js';
import { createQuickBookmarkAction } from './core/QuickBookmark.js';
import { createRemoteSyncAdapter } from './core/sync/RemoteSyncAdapter.js';
import { initI18n, t } from './core/i18n.js';

/** Only our packaged new-tab document may talk to the website-icon endpoints. */
function isOwnNewTab(runtime, sender) {
  let senderUrl;
  try {
    senderUrl = new URL(sender?.url);
  } catch {
    return false;
  }
  return sender?.id === runtime.id
    && `${senderUrl.protocol}//${senderUrl.host}${senderUrl.pathname}` === runtime.getURL('index.html');
}

function httpUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function createSiteIconMessageHandler(runtime, discover = discoverSiteIcons, fetchIcon = fetchSiteIconData) {
  return (message, sender, sendResponse) => {
    const isDiscovery = message?.type === 'site-icons:discover';
    if (!isDiscovery && message?.type !== 'site-icons:fetch') return false;
    if (!isOwnNewTab(runtime, sender)) return false;
    const targetUrl = httpUrl(message.url);
    if (!targetUrl) {
      sendResponse({ ok: false, error: 'Invalid website icon URL' });
      return false;
    }
    const task = isDiscovery
      ? discover(targetUrl).then(result => ({ ok: true, candidates: result.candidates, reachable: result.reachable }))
      : fetchIcon(targetUrl).then(icon => ({ ok: true, ...icon }));
    Promise.resolve().then(() => task).then(
      sendResponse,
      () => sendResponse({ ok: false, error: isDiscovery ? 'Website icon discovery failed' : 'Website icon download failed' })
    );
    return true;
  };
}

chrome.runtime.onMessage.addListener(createSiteIconMessageHandler(chrome.runtime));

const remoteSync = createRemoteSyncAdapter();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  if (!type || !type.startsWith('sync:remote-')) return false;
  if (!isOwnNewTab(chrome.runtime, sender)) return false;

  (async () => {
    await initI18n({ storage: null, chromeStorage: chrome.storage?.local });
    const stored = (await chrome.storage?.local?.get?.(['markpad_sync_config_v1', 'markpad_sync_secrets_v1'])) || {};
    const config = message.config || stored.markpad_sync_config_v1 || {};
    const secrets = message.secrets || stored.markpad_sync_secrets_v1 || {};

    if (type === 'sync:remote-test') {
      return await remoteSync.test(config, secrets);
    }
    if (type === 'sync:remote-check') {
      return await remoteSync.check(config, secrets);
    }
    if (type === 'sync:remote-pull') {
      return await remoteSync.pull(config, secrets);
    }
    if (type === 'sync:remote-push') {
      return await remoteSync.push(config, secrets, {
        payload: message.payload,
        expectedRev: message.expectedRev || null,
        force: Boolean(message.force)
      });
    }
    return { ok: false, error: t('bgUnknownRemoteCmd') };
  })()
    .then(result => sendResponse(result))
    .catch(err => sendResponse({ ok: false, error: err?.message || t('bgRemoteSyncFailed') }));
  return true;
});

const quickBookmark = createQuickBookmarkAction(chrome);
chrome.action.onClicked.addListener(quickBookmark.handleClick);
chrome.tabs.onUpdated.addListener(quickBookmark.handleTabUpdated);
chrome.tabs.onRemoved.addListener(quickBookmark.handleTabRemoved);

const NATIVE_HOST_NAME = 'com.wenje.markpad';
const NATIVE_INLINE_WRITE_BYTES = 512 * 1024;
const NATIVE_CHUNK_CHARS = 256 * 1024;

async function sendNativeHost(req) {
  await initI18n({ storage: null, chromeStorage: chrome.storage?.local });
  const fn = chrome.runtime?.sendNativeMessage;
  if (typeof fn !== 'function') {
    const err = new Error(t('bgNativeUnavailable'));
    err.unavailable = true;
    throw err;
  }
  try {
    return await fn.call(chrome.runtime, NATIVE_HOST_NAME, req);
  } catch (err) {
    const wrapped = new Error(err?.message || t('bgNativeConnectFailed'));
    wrapped.unavailable = true;
    throw wrapped;
  }
}

async function handleNativeSyncMessage(message) {
  const type = message?.type;
  if (type === 'sync:native-ping') {
    return await sendNativeHost({ action: 'ping' });
  }
  if (type === 'sync:native-stat') {
    return await sendNativeHost({ action: 'stat' });
  }
  if (type === 'sync:native-read') {
    const res = await sendNativeHost({ action: 'read' });
    if (!res?.ok || !res.exists || !res.chunked) return res;
    const chunks = [];
    const chunkSize = res.chunkSize || NATIVE_CHUNK_CHARS;
    for (let offset = 0; offset < res.totalLength; offset += chunkSize) {
      const part = await sendNativeHost({
        action: 'readChunk',
        transferId: res.transferId,
        offset,
        length: chunkSize
      });
      if (!part?.ok) return part;
      chunks.push(part.chunk);
    }
    return { ok: true, exists: true, text: chunks.join(''), configPath: res.configPath };
  }
  if (type === 'sync:native-write') {
    const text = String(message.text || '');
    const createSnapshot = Boolean(message.createSnapshot);
    const maxSnapshots = message.maxSnapshots;
    const byteLen = new TextEncoder().encode(text).length;
    if (byteLen <= NATIVE_INLINE_WRITE_BYTES) {
      return await sendNativeHost({ action: 'write', text, createSnapshot, maxSnapshots });
    }
    const begin = await sendNativeHost({ action: 'writeBegin', createSnapshot, maxSnapshots });
    if (!begin?.ok) return begin;
    for (let offset = 0; offset < text.length; offset += NATIVE_CHUNK_CHARS) {
      const part = await sendNativeHost({
        action: 'writeChunk',
        transferId: begin.transferId,
        chunk: text.slice(offset, offset + NATIVE_CHUNK_CHARS)
      });
      if (!part?.ok) return part;
    }
    return await sendNativeHost({ action: 'writeCommit', transferId: begin.transferId });
  }
  if (type === 'sync:native-listSnapshots') {
    return await sendNativeHost({ action: 'listSnapshots' });
  }
  if (type === 'sync:native-readSnapshot') {
    return await sendNativeHost({ action: 'readSnapshot', filename: message.filename });
  }
  await initI18n({ storage: null, chromeStorage: chrome.storage?.local });
  return { ok: false, error: t('bgUnknownNativeCmd') };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  if (!type || !type.startsWith('sync:native-')) return false;
  if (!isOwnNewTab(chrome.runtime, sender)) return false;

  handleNativeSyncMessage(message)
    .then(result => sendResponse(result))
    .catch(async err => {
      await initI18n({ storage: null, chromeStorage: chrome.storage?.local });
      sendResponse({
        ok: false,
        unavailable: Boolean(err?.unavailable),
        error: err?.message || t('bgNativeCommFailed')
      });
    });
  return true;
});
