import { appendQuickBookmarkToTree } from './sync/BookmarkTreeModel.js';
import { INDEPENDENT_TREE_STORAGE_KEY } from './sync/IndependentBookmarkStore.js';
import { initI18n, t } from './i18n.js';

export const QUICK_BOOKMARK_TITLE = 'MarkPad：点击添加当前页面到书签栏';

const FEEDBACK = {
  created: { text: '✓', color: '#222222', key: 'quickBookmarkCreated' },
  exists: { text: '=', color: '#666666', key: 'quickBookmarkExists' },
  unsupported: { text: '?', color: '#666666', key: 'quickBookmarkUnsupported' },
  loading: { text: '?', color: '#666666', key: 'quickBookmarkLoading' },
  failed: { text: '!', color: '#C43B3B', key: 'quickBookmarkFailed' }
};

function findBookmarkBar(tree) {
  const roots = tree[0]?.children || [];
  const writable = node => node.id && !node.url && !node.unmodifiable;
  const bar = roots.find(node => node.folderType === 'bookmarks-bar' && writable(node));
  // Older Chrome versions omit folderType; retain the bookmark tree's root order.
  return bar || (roots.every(node => !node.folderType) ? roots.find(writable) : null);
}

export function createQuickBookmarkAction(api) {
  const pending = new Map();
  const feedbackSessions = new Map();

  async function setFeedback(tabId, state) {
    // A closed tab or failed badge must never turn a successful write into a retry.
    await Promise.allSettled([
      Promise.resolve().then(() => api.action.setBadgeBackgroundColor({ tabId, color: state.color })),
      Promise.resolve().then(() => api.action.setBadgeText({ tabId, text: state.text })),
      Promise.resolve().then(() => api.action.setTitle({ tabId, title: state.title }))
    ]);
  }

  async function saveToIndependent(url, title) {
    const stored = await api.storage?.local?.get?.([INDEPENDENT_TREE_STORAGE_KEY]);
    const result = appendQuickBookmarkToTree(stored?.[INDEPENDENT_TREE_STORAGE_KEY], title, url);
    if (result.status === 'exists') return 'exists';
    await api.storage?.local?.set?.({ [INDEPENDENT_TREE_STORAGE_KEY]: result.tree });
    return 'created';
  }

  async function save(url, title) {
    let isIndependent = false;
    if (api.storage?.local) {
      try {
        const stored = await api.storage.local.get(['markpad_sync_config_v1', INDEPENDENT_TREE_STORAGE_KEY]);
        isIndependent = stored?.markpad_sync_config_v1?.mode !== 'chrome';
      } catch {}
    }

    if (isIndependent) {
      return await saveToIndependent(url, title);
    }

    const canUseChromeBookmarks = Boolean(
      typeof api.bookmarks?.getTree === 'function' &&
      typeof api.bookmarks?.create === 'function' &&
      typeof api.bookmarks?.search === 'function'
    );
    if (!canUseChromeBookmarks) {
      return await saveToIndependent(url, title);
    }

    const bar = findBookmarkBar(await api.bookmarks.getTree());
    if (!bar) {
      throw new Error('No writable bookmark bar');
    }

    const matches = await api.bookmarks.search({ url });
    if (matches.some(node => node.url === url)) return 'exists';
    await api.bookmarks.create({ parentId: bar.id, title, url });
    if (api.storage?.local) {
      api.storage.local.set({ markpad_last_quick_write_at: Date.now() }).catch?.(() => {});
    }
    return 'created';
  }

  async function handleClick(tab) {
    if (!Number.isInteger(tab?.id) || tab.id < 0) return;
    const tabId = tab.id;
    const session = {};
    feedbackSessions.set(tabId, session);
    let status;
    let url;
    try {
      const parsed = new URL(tab.url);
      if (['http:', 'https:', 'file:'].includes(parsed.protocol)) url = parsed.href;
    } catch {}

    if (!url) {
      status = 'unsupported';
    } else if (tab.pendingUrl && tab.pendingUrl !== tab.url) {
      status = 'loading';
    } else {
      const title = tab.title?.trim() || url;
      try {
        let request = pending.get(url);
        if (!request) {
          request = save(url, title).finally(() => pending.delete(url));
          pending.set(url, request);
        }
        status = await request;
      } catch {
        status = 'failed';
      }
    }

    if (feedbackSessions.get(tabId) === session) {
      await initI18n({ storage: null, chromeStorage: api.storage?.local });
      const state = FEEDBACK[status];
      await setFeedback(tabId, { text: state.text, color: state.color, title: `MarkPad: ${t(state.key)}` });
    }
    return status;
  }

  async function handleTabUpdated(tabId, changeInfo) {
    if (changeInfo.url === undefined && changeInfo.status !== 'loading') return;
    feedbackSessions.delete(tabId);
    await initI18n({ storage: null, chromeStorage: api.storage?.local });
    await setFeedback(tabId, { text: '', color: '#222222', title: t('quickBookmarkTitle') });
  }

  function handleTabRemoved(tabId) {
    feedbackSessions.delete(tabId);
  }

  return { handleClick, handleTabUpdated, handleTabRemoved };
}
