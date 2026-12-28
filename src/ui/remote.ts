// Samsung Tizen TV & Chromium 69 keyboard/remote handler

export const TV_KEYS = {
  LEFT: 37,
  UP: 38,
  RIGHT: 39,
  DOWN: 40,
  ENTER: 13,
  BACK: 10009,
  EXIT: 10182,
  PLAY_PAUSE: 10252,
  PLAY: 415,
  PAUSE: 19,
  STOP: 413,
  REWIND: 412,
  FAST_FORWARD: 417,
  CH_UP: 427,
  CH_DOWN: 428,
  CH_LIST: 10073,
  PREV_CH: 10190,
  INFO: 457,
  GUIDE: 458,
  SEARCH: 10225,
  CAPTION: 10221
};

export function registerTizenKeys(): void {
  try {
    var dev = window.tizen && window.tizen.tvinputdevice;
    if (!dev) return;
    var wanted = [
      'MediaPlayPause',
      'MediaPlay',
      'MediaPause',
      'MediaStop',
      'MediaRewind',
      'MediaFastForward',
      'ChannelUp',
      'ChannelDown',
      'ChannelList',
      'PreviousChannel',
      'Info',
      'Guide',
      'Search',
      'Caption',
      'Exit'
    ];
    if (typeof dev.registerKeyBatch === 'function') {
      var supportedNames: Record<string, boolean> = {};
      try {
        var sup = dev.getSupportedKeys();
        for (var i = 0; i < sup.length; i++) supportedNames[sup[i].name] = true;
      } catch (_e) {
        for (var j = 0; j < wanted.length; j++) supportedNames[wanted[j]] = true;
      }
      var filtered = wanted.filter((k) => supportedNames[k]);
      if (filtered.length > 0) {
        dev.registerKeyBatch(filtered);
      }
    } else {
      for (var k = 0; k < wanted.length; k++) {
        try {
          dev.registerKey(wanted[k]);
        } catch (_ignored) {
          // unsupported key on this remote
        }
      }
    }
  } catch (_e) {
    // non-Tizen browser environment
  }
}

export function isTextEditingElement(el: Element | null): boolean {
  if (!el) return false;
  var tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    var type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return type !== 'button' && type !== 'submit' && type !== 'checkbox';
  }
  return false;
}

export function isBackKey(e: KeyboardEvent): boolean {
  var code = e.keyCode || e.which;
  if (code === TV_KEYS.BACK || code === 27) return true;
  if (code === 8 && !isTextEditingElement(document.activeElement)) return true;
  if (e.key === 'XF86Back' || e.key === 'GoBack' || e.key === 'Escape') return true;
  return false;
}

export function focusElement(el: HTMLElement | null | undefined): void {
  if (!el) return;
  try {
    el.focus();
  } catch (_ignored) {
    // skip
  }
}

export function getFocusableInside(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  var nodes = container.querySelectorAll(
    'button:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled])'
  );
  var out: HTMLElement[] = [];
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i] as HTMLElement;
    if (el.offsetParent !== null || el === document.activeElement) {
      out.push(el);
    }
  }
  return out;
}

export function moveLinearFocus(container: HTMLElement | null, delta: number): boolean {
  var list = getFocusableInside(container);
  if (list.length === 0) return false;
  var cur = document.activeElement as HTMLElement | null;
  var idx = cur ? list.indexOf(cur) : -1;
  if (idx === -1) {
    focusElement(list[0]);
    return true;
  }
  var next = idx + delta;
  if (next < 0) next = 0;
  if (next >= list.length) next = list.length - 1;
  if (next !== idx) {
    focusElement(list[next]);
    return true;
  }
  return false;
}

export function moveSpatialFocus(
  container: HTMLElement | null,
  dir: 'left' | 'right' | 'up' | 'down'
): boolean {
  var items = getFocusableInside(container);
  if (items.length === 0) return false;
  var cur = document.activeElement as HTMLElement | null;
  if (!cur || items.indexOf(cur) === -1) {
    focusElement(items[0]);
    return true;
  }
  var rect = cur.getBoundingClientRect();
  var cx = rect.left + rect.width / 2;
  var cy = rect.top + rect.height / 2;

  var best: HTMLElement | null = null;
  var bestScore = Infinity;

  for (var i = 0; i < items.length; i++) {
    var cand = items[i];
    if (cand === cur) continue;
    var r = cand.getBoundingClientRect();
    var tx = r.left + r.width / 2;
    var ty = r.top + r.height / 2;
    var dx = tx - cx;
    var dy = ty - cy;

    if (dir === 'left' && dx >= -4) continue;
    if (dir === 'right' && dx <= 4) continue;
    if (dir === 'up' && dy >= -4) continue;
    if (dir === 'down' && dy <= 4) continue;

    var primary = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
    var ortho = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    var score = primary + ortho * 2.4;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (best) {
    focusElement(best);
    if (typeof best.scrollIntoView === 'function') {
      try {
        best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch (_e) {
        best.scrollIntoView(false);
      }
    }
    return true;
  }
  return false;
}

export function attachLongPressOk(
  el: HTMLElement,
  onShortClick: () => void,
  onLongPress: () => void
): void {
  var timer: number | null = null;
  var firedLong = false;

  el.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code !== TV_KEYS.ENTER) return;
    if (e.repeat) {
      e.preventDefault();
      if (!firedLong) {
        firedLong = true;
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        onLongPress();
      }
      return;
    }
    e.preventDefault();
    firedLong = false;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      firedLong = true;
      onLongPress();
    }, 450);
  });

  el.addEventListener('keyup', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code !== TV_KEYS.ENTER) return;
    e.preventDefault();
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (!firedLong) {
      onShortClick();
    }
    firedLong = false;
  });

  el.addEventListener('click', (e: MouseEvent) => {
    // handle mouse / Android virtual touch events if detail !== 0 or pointer triggered
    if (e.detail > 0 || (e as unknown as { pointerType?: string }).pointerType) {
      onShortClick();
    }
  });
}
