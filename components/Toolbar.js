import EventBus from '../core/EventBus.js';
import BookmarkStore from '../core/BookmarkStore.js';
import { showActionMenu } from '../core/ActionMenu.js';
import { t } from '../core/i18n.js';

export default class Toolbar {
  constructor(grid, getActiveGrid = () => grid) {
    this.grid = grid;
    this.getActiveGrid = getActiveGrid;
    const byId = (id) => document.getElementById(id);
    const isLocked = () => Boolean(BookmarkStore.isMcpEditing?.() || document.body?.classList?.contains('mcp-editing-locked'));
    byId('new-trigger').onclick = () => { if (!isLocked()) EventBus.emit('toolbar:newBookmark'); };
    byId('organize-trigger').onclick = () => {
      if (isLocked()) return;
      const active = this.getActiveGrid();
      active.setOrganizing(!active.organizing);
    };
    byId('organize-done').onclick = () => {
      this.getActiveGrid().setOrganizing(false);
      byId('organize-trigger').focus();
    };
    byId('settings-trigger').onclick = () => { if (!isLocked()) EventBus.emit('settings:open'); };
    const selected = () => {
      const active = this.getActiveGrid();
      return [...active.cards.values()].filter((card) => active.selectedCards.has(card.data.id));
    };
    byId('action-rename').onclick = () => selected()[0]?.startEdit();
    byId('action-icon').onclick = () => {
      const card = selected()[0];
      if (card)
        EventBus.emit('iconStudio:open', { bookmark: card.data, returnFocus: byId('action-icon') });
    };
    byId('action-move').onclick = () =>
      EventBus.emit('card:move', {
        ids: selected().map((card) => card.data.id),
        returnFocus: byId('action-move')
      });
    const requestDelete = () => {
      const cards = selected();
      if (cards.length)
        EventBus.emit('card:requestDelete', {
          ids: cards.map((card) => card.data.id),
          returnFocus: byId('action-delete')
        });
    };
    byId('action-delete').onclick = requestDelete;
    EventBus.on('selection:delete', requestDelete);
    byId('action-more').onclick = (event) => {
      const active = this.getActiveGrid();
      const one = selected().length === 1 ? selected()[0] : null;
      const rows = [];
      const overflow = [
        ['action-rename', 'pencil', t('menuRenameEllipsis'), Boolean(one)],
        ['action-move', 'folder-input', t('menuMoveEllipsis'), active.selectedCards.size > 0],
        ['action-icon', 'image', t('menuEditIconEllipsis'), Boolean(one)],
        ['action-delete', 'trash', t('menuDeleteEllipsis'), active.selectedCards.size > 0]
      ];
      for (const [id, icon, label, enabled] of overflow)
        if (byId(id).hidden && enabled)
          rows.push({ icon, label, className: id === 'action-delete' ? 'danger' : '', action: () => byId(id).onclick() });
      rows.push({ icon: 'square-check', label: t('actionSelectAll'), action: () => active.selectAll() });
      if (active.selectedCards.size)
        rows.push({ icon: 'square-check', label: t('actionClearSelection'), action: () => active.clearSelection() });
      showActionMenu(event.currentTarget, rows);
    };
    EventBus.on('selection:changed', () => this.update());
    EventBus.on('mcp:lockChanged', () => this.update());
    EventBus.on('i18n:changed', () => this.update());
    this.update();
    new ResizeObserver(() =>
      document.documentElement.style.setProperty(
        '--toolbar-height',
        `${byId('toolbar').getBoundingClientRect().height}px`
      )
    ).observe(byId('toolbar'));
    new ResizeObserver(() => this.fitActions()).observe(byId('selection-bar'));
    document.fonts?.ready.then(() => this.fitActions());
  }

  update() {
    const active = this.getActiveGrid();
    const locked = Boolean(BookmarkStore.isMcpEditing?.() || document.body?.classList?.contains('mcp-editing-locked'));
    const count = active.selectedCards.size;
    for (const id of ['new-trigger', 'organize-trigger', 'settings-trigger']) {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = locked;
    }
    document.getElementById('selection-bar').hidden = locked || !active.organizing;
    document
      .getElementById('organize-trigger')
      .setAttribute('aria-pressed', String(active.organizing));
    document.getElementById('selection-count').textContent = t('selectionCount', { count });
    document.body.classList.toggle('is-organizing', active.organizing);
    for (const id of ['action-rename', 'action-icon'])
      document.getElementById(id).disabled = count !== 1;
    for (const id of ['action-move', 'action-delete'])
      document.getElementById(id).disabled = !count;
    this.fitActions();
  }

  fitActions() {
    const bar = document.getElementById('selection-bar');
    if (bar.hidden) return;
    const actions = bar.querySelector('.selection-actions');
    const buttons = [...actions.children];
    buttons.forEach((button) => {
      button.hidden = false;
    });
    const style = getComputedStyle(bar),
      gap = parseFloat(getComputedStyle(actions).gap);
    const available =
      bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const used = () =>
      document.getElementById('selection-count').getBoundingClientRect().width +
      document.getElementById('organize-done').getBoundingClientRect().width +
      parseFloat(style.gap) * 2 +
      buttons
        .filter((button) => !button.hidden)
        .reduce((sum, button) => sum + parseFloat(getComputedStyle(button).width) + gap, -gap);
    for (const id of ['action-icon', 'action-rename', 'action-move', 'action-delete']) {
      if (used() <= available) break;
      document.getElementById(id).hidden = true;
    }
  }
}
