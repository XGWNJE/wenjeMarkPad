/**
 * Router - 导航层：当前路径状态、history 管理
 */
import EventBus from './EventBus.js';
import { t } from './i18n.js';

class Router {
  constructor() {
    // 导航栈；根节点 ID 启动时由数据层解析（Chrome 账号书签模式下不固定为 '1'）
    this.stack = [{ id: null, title: t('bookmarkLabel') }];
    this.currentIndex = 0;

    // 初始化
    this.init();
  }

  /**
   * 设置根节点（启动时解析真实 ID 后调用）
   * @param {string} id - 书签栏根节点 ID
   * @param {string} [title] - 根节点标题（跟随浏览器语言）
   */
  setRoot(id, title) {
    this.stack[0] = { id, title: title || this.stack[0].title };
  }

  /**
   * 获取根节点 ID
   */
  getRootId() {
    return this.stack[0].id;
  }

  init() {
    // 替换初始历史状态，确保所有历史都有统一的 state 格式
    history.replaceState({ index: 0 }, '', location.href);

    // 监听浏览器返回/前进
    window.addEventListener('popstate', (e) => {
      if (e.state && e.state.index !== undefined) {
        this.currentIndex = Math.max(0, Math.min(this.stack.length - 1, e.state.index));
        EventBus.emit('navigate', this.getCurrent());
      }
    });
  }

  /**
   * 获取当前位置
   */
  getCurrent() {
    return this.stack[this.currentIndex];
  }

  /**
   * 获取完整路径
   */
  getPath() {
    return this.stack.slice(0, this.currentIndex + 1);
  }

  /**
   * 获取悬浮层内的文件夹路径（不含根书签栏）
   */
  getFolderPath() {
    return this.stack.slice(1, this.currentIndex + 1);
  }

  /**
   * 当前是否处于文件夹悬浮展开状态
   */
  isFolderOpen() {
    return this.currentIndex > 0;
  }

  /**
   * 进入文件夹
   * @param {string} id - 文件夹 ID
   * @param {string} title - 文件夹标题
   */
  push(id, title) {
    // 如果不是当前层，先清空前进栈
    if (this.currentIndex < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.currentIndex + 1);
    }

    this.stack.push({ id, title });
    this.currentIndex++;

    // 添加浏览器历史
    history.pushState({ index: this.currentIndex }, '', `#${id}`);

    EventBus.emit('navigate', this.getCurrent());
  }

  /**
   * 返回上级
   */
  back() {
    if (this.currentIndex > 0) {
      this.currentIndex--;
      history.back();
    }
  }

  /**
   * 返回上级（pruneEmptyFolder 兼容入口）
   */
  pop() {
    this.back();
  }

  /**
   * 收起悬浮文件夹并回到主桌面根目录
   */
  close() {
    if (this.currentIndex === 0) return;
    this.currentIndex = 0;
    this.stack = [this.stack[0]];
    history.replaceState({ index: 0 }, '', location.pathname + location.search);
    EventBus.emit('navigate', this.getCurrent());
  }

  /**
   * 同步更新栈中指定文件夹的标题
   * @param {string} id - 文件夹 ID
   * @param {string} title - 新标题
   */
  updateTitle(id, title) {
    for (const item of this.stack) {
      if (item.id === id) item.title = title;
    }
  }

  /**
   * 跳转到指定索引
   * @param {number} index - 栈索引
   */
  goToIndex(index) {
    if (index >= 0 && index < this.stack.length && index !== this.currentIndex) {
      this.currentIndex = index;
      const url = index === 0 ? location.pathname + location.search : `#${this.getCurrent().id}`;
      history.replaceState({ index }, '', url);
      EventBus.emit('navigate', this.getCurrent());
    }
  }

  /**
   * 是否能返回
   */
  canBack() {
    return this.currentIndex > 0;
  }

  /**
   * 是否能前进
   */
  canForward() {
    return this.currentIndex < this.stack.length - 1;
  }
}

export default new Router();