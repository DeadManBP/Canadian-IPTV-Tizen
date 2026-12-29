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

export function isMultilineTextElement(el: Element | null): boolean {
  if (!el) return false;
  var tag = el.tagName.toUpperCase();
  return tag === 'TEXTAREA' || tag === 'SELECT';
}

var lastBackHandledAt = 0;

export function markBackHandled(): void {
  lastBackHandledAt = Date.now();
}

export function wasBackJustHandled(windowMs?: number): boolean {
  return Date.now() - lastBackHandledAt < (windowMs || 350);
}

export function isBackKey(e: KeyboardEvent): boolean {
  var code = e.keyCode || e.which;
  if (code === TV_KEYS.BACK || code === 27 || code === 461) return true;
  if (code === 8 && !isTextEditingElement(document.activeElement)) return true;
  if (
    e.key === 'XF86Back' ||
    e.key === 'GoBack' ||
    e.key === 'Escape' ||
    e.key === 'BrowserBack' ||
    e.key === 'Back'
  ) {
    return true;
  }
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

export function focusNoScroll(el: HTMLElement | null | undefined): void {
  if (!el) return;
  try {
    el.focus({ preventScroll: true });
  } catch (_ignored) {
    focusElement(el);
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
    if (r.width < 2 || r.height < 2) continue;
    var tx = r.left + r.width / 2;
    var ty = r.top + r.height / 2;
    var dx = tx - cx;
    var dy = ty - cy;

    var overlapX = Math.min(rect.right, r.right) - Math.max(rect.left, r.left);
    var overlapY = Math.min(rect.bottom, r.bottom) - Math.max(rect.top, r.top);

    if (dir === 'left') {
      if (dx >= -4) continue;
      if (overlapY >= -4 ? r.right > rect.right - 4 : r.right > rect.left + 8) continue;
    } else if (dir === 'right') {
      if (dx <= 4) continue;
      if (overlapY >= -4 ? r.left < rect.left + 4 : r.left < rect.right - 8) continue;
    } else if (dir === 'up') {
      if (dy >= -4) continue;
      if (overlapX >= -4 ? r.bottom > rect.bottom - 4 : r.bottom > rect.top + 8) continue;
    } else if (dir === 'down') {
      if (dy <= 4) continue;
      if (overlapX >= -4 ? r.top < rect.top + 4 : r.top < rect.bottom - 8) continue;
    }

    var primaryGap =
      dir === 'left'
        ? Math.max(0, rect.left - r.right)
        : dir === 'right'
        ? Math.max(0, r.left - rect.right)
        : dir === 'up'
        ? Math.max(0, rect.top - r.bottom)
        : Math.max(0, r.top - rect.bottom);

    var orthoGap =
      dir === 'left' || dir === 'right'
        ? (overlapY >= 0 ? 0 : -overlapY)
        : (overlapX >= 0 ? 0 : -overlapX);

    var centerPrimary = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
    var centerOrtho = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    var score = primaryGap + orthoGap * 2.5 + centerPrimary * 0.08 + centerOrtho * 0.02;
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

export function isLeftKey(e: KeyboardEvent): boolean {
  var code = e.keyCode || e.which;
  return code === TV_KEYS.LEFT || code === 21 || e.key === 'ArrowLeft' || e.key === 'Left';
}

export function isRightKey(e: KeyboardEvent): boolean {
  var code = e.keyCode || e.which;
  return code === TV_KEYS.RIGHT || code === 22 || e.key === 'ArrowRight' || e.key === 'Right';
}

export function isConfirmKey(e: KeyboardEvent): boolean {
  var code = e.keyCode || e.which;
  return (
    code === TV_KEYS.ENTER ||
    code === 23 ||
    code === 66 ||
    e.key === 'Enter' ||
    e.key === 'Accept'
  );
}

export function attachLongPressOk(
  el: HTMLElement,
  onShortClick: () => void,
  onLongPress: () => void
): void {
  var timer: number | null = null;
  var firedLong = false;
  var keyDownArmed = false;
  var lastLongAt = 0;

  var triggerLong = () => {
    firedLong = true;
    lastLongAt = Date.now();
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    onLongPress();
  };

  el.addEventListener('blur', () => {
    keyDownArmed = false;
    firedLong = false;
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  });

  el.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!isConfirmKey(e)) return;
    e.preventDefault();
    if (e.repeat) {
      if (keyDownArmed && !firedLong) {
        triggerLong();
      }
      return;
    }
    if (keyDownArmed) {
      return;
    }
    keyDownArmed = true;
    firedLong = false;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      if (!keyDownArmed || firedLong) return;
      triggerLong();
    }, 450);
  });

  el.addEventListener('keyup', (e: KeyboardEvent) => {
    if (!isConfirmKey(e)) return;
    e.preventDefault();
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    var wasArmed = keyDownArmed;
    var wasLong = firedLong;
    keyDownArmed = false;
    firedLong = false;
    if (wasArmed && !wasLong) {
      onShortClick();
    }
  });

  el.addEventListener('click', (e: MouseEvent) => {
    if (Date.now() - lastLongAt < 350) return;
    // handle mouse / Android virtual touch events if detail !== 0 or pointer triggered
    if (e.detail > 0 || (e as unknown as { pointerType?: string }).pointerType) {
      onShortClick();
    }
  });
}
