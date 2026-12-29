import { attachLongPressOk, focusNoScroll, isLeftKey, isRightKey, TV_KEYS } from './remote';

export interface VirtualListOptions<T> {
  container: HTMLElement;
  items: T[];
  rowHeight: number;
  className?: string;
  renderRow: (item: T, index: number, el: HTMLButtonElement) => void;
  onFocusIndex?: (item: T, index: number) => void;
  onSelect: (item: T, index: number) => void;
  onLongPress?: (item: T, index: number) => void;
  onRight?: (item: T, index: number) => void;
  onLeft?: (item: T, index: number) => void;
  onTop?: () => void;
  initialIndex?: number;
}

export class VirtualList<T> {
  private opts: VirtualListOptions<T>;
  private viewport: HTMLElement;
  private spacer: HTMLElement;
  private windowHost: HTMLElement;
  private rowPool: HTMLButtonElement[] = [];
  private focusedIndex = 0;
  private startIdx = -1;
  private endIdx = -1;
  private rafPending = false;

  constructor(opts: VirtualListOptions<T>) {
    this.opts = opts;
    this.focusedIndex = Math.max(0, Math.min(opts.initialIndex || 0, Math.max(0, opts.items.length - 1)));

    this.viewport = opts.container;
    this.viewport.classList.add(opts.className || 'table-list');
    this.viewport.innerHTML = '';

    this.spacer = document.createElement('div');
    this.spacer.style.position = 'relative';
    this.spacer.style.width = '100%';
    this.spacer.style.height = opts.items.length * opts.rowHeight + 'px';

    this.windowHost = document.createElement('div');
    this.windowHost.style.position = 'absolute';
    this.windowHost.style.left = '0';
    this.windowHost.style.right = '0';
    this.windowHost.style.top = '0';

    this.spacer.appendChild(this.windowHost);
    this.viewport.appendChild(this.spacer);

    this.viewport.addEventListener('scroll', () => {
      if (!this.rafPending) {
        this.rafPending = true;
        window.requestAnimationFrame(() => {
          this.rafPending = false;
          this.renderWindow(false);
        });
      }
    });

    this.renderWindow(false);
    this.scrollToIndex(this.focusedIndex, false);
  }

  public setItems(items: T[], focusIndex?: number, focusDom?: boolean): void {
    var hadFocus = !!(document.activeElement && this.viewport.contains(document.activeElement));
    this.opts.items = items;
    this.spacer.style.height = items.length * this.opts.rowHeight + 'px';
    if (typeof focusIndex === 'number') {
      this.focusedIndex = Math.max(0, Math.min(focusIndex, Math.max(0, items.length - 1)));
    } else if (this.focusedIndex >= items.length) {
      this.focusedIndex = Math.max(0, items.length - 1);
    }
    this.startIdx = -1;
    this.endIdx = -1;
    var shouldFocus = typeof focusDom === 'boolean' ? focusDom : hadFocus;
    if (shouldFocus && items.length > 0) {
      this.scrollToIndex(this.focusedIndex, true);
    } else {
      this.renderWindow(false);
    }
  }

  public refreshVisible(): void {
    this.startIdx = -1;
    this.renderWindow(false);
  }

  public getFocusedIndex(): number {
    return this.focusedIndex;
  }

  public focusIndex(idx: number, shouldFocusDom?: boolean): void {
    if (this.opts.items.length === 0) return;
    var target = Math.max(0, Math.min(idx, this.opts.items.length - 1));
    this.focusedIndex = target;
    this.scrollToIndex(target, shouldFocusDom !== false);
  }

  public scrollToIndex(idx: number, focusDom: boolean): void {
    if (this.opts.items.length === 0) return;
    var rh = this.opts.rowHeight;
    var vh = this.viewport.clientHeight || 600;
    var top = idx * rh;
    var bottom = top + rh;
    var curTop = this.viewport.scrollTop;

    if (top < curTop + rh || bottom > curTop + vh - rh) {
      this.viewport.scrollTop = Math.max(0, top - Math.floor((vh - rh) * 0.35));
    }

    this.renderWindow(focusDom);
    if (this.opts.onFocusIndex && this.opts.items[idx]) {
      this.opts.onFocusIndex(this.opts.items[idx], idx);
    }
    if (focusDom && this.viewport.clientHeight === 0) {
      window.requestAnimationFrame(() => {
        if (this.viewport.clientHeight > 0 && idx === this.focusedIndex) {
          this.scrollToIndex(idx, true);
        }
      });
    }
  }

  private renderWindow(focusDom: boolean): void {
    var total = this.opts.items.length;
    if (total === 0) {
      this.windowHost.innerHTML = '';
      this.rowPool = [];
      this.startIdx = -1;
      this.endIdx = -1;
      return;
    }

    var rh = this.opts.rowHeight;
    var vh = this.viewport.clientHeight || 720;
    var scrollTop = this.viewport.scrollTop;
    var visibleCount = Math.ceil(vh / rh);
    var nextStart = Math.max(0, Math.floor(scrollTop / rh) - 4);
    var nextEnd = Math.min(total - 1, nextStart + visibleCount + 10);

    if (nextStart === this.startIdx && nextEnd === this.endIdx) {
      if (focusDom) this.focusRowAt(this.focusedIndex);
      return;
    }
    var hadFocusInside = !!(document.activeElement && this.viewport.contains(document.activeElement));
    this.startIdx = nextStart;
    this.endIdx = nextEnd;

    this.windowHost.style.top = nextStart * rh + 'px';
    var needed = nextEnd - nextStart + 1;

    while (this.rowPool.length < needed) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.style.height = rh + 'px';
      this.wireRowEvents(btn);
      this.rowPool.push(btn);
    }

    this.windowHost.innerHTML = '';
    for (var i = 0; i < needed; i++) {
      var itemIdx = nextStart + i;
      var rowEl = this.rowPool[i];
      rowEl.dataset.vindex = String(itemIdx);
      this.opts.renderRow(this.opts.items[itemIdx], itemIdx, rowEl);
      this.windowHost.appendChild(rowEl);
    }

    if (
      focusDom ||
      (hadFocusInside && this.focusedIndex >= nextStart && this.focusedIndex <= nextEnd)
    ) {
      this.focusRowAt(this.focusedIndex);
    }
  }

  private focusRowAt(idx: number): void {
    for (var i = 0; i < this.rowPool.length; i++) {
      var btn = this.rowPool[i];
      if (Number(btn.dataset.vindex) === idx && btn.parentNode === this.windowHost) {
        focusNoScroll(btn);
        break;
      }
    }
  }

  private wireRowEvents(btn: HTMLButtonElement): void {
    var getIdx = () => parseInt(btn.dataset.vindex || '0', 10) || 0;

    btn.addEventListener('focus', () => {
      var idx = getIdx();
      this.focusedIndex = idx;
      if (this.opts.onFocusIndex && this.opts.items[idx]) {
        this.opts.onFocusIndex(this.opts.items[idx], idx);
      }
    });

    attachLongPressOk(
      btn,
      () => {
        var idx = getIdx();
        if (this.opts.items[idx]) this.opts.onSelect(this.opts.items[idx], idx);
      },
      () => {
        var idx = getIdx();
        if (this.opts.onLongPress && this.opts.items[idx]) {
          this.opts.onLongPress(this.opts.items[idx], idx);
        }
      }
    );

    btn.addEventListener('keydown', (e: KeyboardEvent) => {
      var code = e.keyCode || e.which;
      var idx = getIdx();
      if (code === TV_KEYS.UP) {
        e.preventDefault();
        e.stopPropagation();
        if (idx > 0) {
          this.focusIndex(idx - 1, true);
        } else if (this.opts.onTop) {
          this.opts.onTop();
        }
      } else if (code === TV_KEYS.DOWN) {
        e.preventDefault();
        e.stopPropagation();
        if (idx < this.opts.items.length - 1) this.focusIndex(idx + 1, true);
      } else if (isRightKey(e) && this.opts.onRight) {
        e.preventDefault();
        e.stopPropagation();
        if (this.opts.items[idx]) this.opts.onRight(this.opts.items[idx], idx);
      } else if (isLeftKey(e) && this.opts.onLeft) {
        e.preventDefault();
        e.stopPropagation();
        if (this.opts.items[idx]) this.opts.onLeft(this.opts.items[idx], idx);
      } else if ((code === TV_KEYS.INFO || code === TV_KEYS.CH_LIST) && this.opts.onLongPress) {
        e.preventDefault();
        e.stopPropagation();
        if (this.opts.items[idx]) this.opts.onLongPress(this.opts.items[idx], idx);
      }
    });
  }
}
