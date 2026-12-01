import { discoverSiteIcons, fetchSiteIconData } from './core/icons/SiteIconDiscovery.js';
import { createQuickBookmarkAction } from './core/QuickBookmark.js';
import { createRemoteSyncAdapter } from './core/sync/RemoteSyncAdapter.js';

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
    return { ok: false, error: '未知远程同步指令' };
  })()
    .then(result => sendResponse(result))
    .catch(err => sendResponse({ ok: false, error: err?.message || '远程同步失败' }));
  return true;
});

const quickBookmark = createQuickBookmarkAction(chrome);
chrome.action.onClicked.addListener(quickBookmark.handleClick);
chrome.tabs.onUpdated.addListener(quickBookmark.handleTabUpdated);
chrome.tabs.onRemoved.addListener(quickBookmark.handleTabRemoved);
