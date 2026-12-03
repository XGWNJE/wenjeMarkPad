export const ICON_STYLE_KEY = 'bookmarkIconStyle';
export const ICON_STYLES = Object.freeze({ flat: '彩色扁平' });

export const BUILTIN_ICON_MATCHING_KEY = 'useBuiltinIcons';
export const BUILTIN_ICON_MODES = Object.freeze({ on: '优先内置', off: '仅网站图标' });

export function getIconStyle() {
  return 'flat';
}

export function setIconStyle(value, storage = globalThis.localStorage) {
  if (!Object.hasOwn(ICON_STYLES, value)) return false;
  storage?.setItem(ICON_STYLE_KEY, value);
  return true;
}

export function isBuiltinIconMatchingEnabled(storage = globalThis.localStorage) {
  return storage?.getItem(BUILTIN_ICON_MATCHING_KEY) !== 'off';
}

export function setBuiltinIconMatchingEnabled(value, storage = globalThis.localStorage) {
  if (typeof value === 'boolean') {
    storage?.setItem(BUILTIN_ICON_MATCHING_KEY, value ? 'on' : 'off');
    return true;
  }
  if (Object.hasOwn(BUILTIN_ICON_MODES, value)) {
    storage?.setItem(BUILTIN_ICON_MATCHING_KEY, value);
    return true;
  }
  return false;
}
