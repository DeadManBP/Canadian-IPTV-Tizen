import { escapeHtml } from '../store/helpers';
import {
  focusElement,
  isBackKey,
  markBackHandled,
  moveSpatialFocus,
  TV_KEYS
} from './remote';

var toastTimer: number | null = null;
var toastEl: HTMLElement | null = null;

export function showToast(msg: string, durationMs?: number): void {
  if (toastEl && toastEl.parentNode) {
    toastEl.parentNode.removeChild(toastEl);
  }
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastEl = document.createElement('div');
  toastEl.className = 'tv-toast';
  toastEl.textContent = msg;
  document.body.appendChild(toastEl);
  toastTimer = window.setTimeout(() => {
    if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
    toastEl = null;
  }, durationMs || 2600);
}

var modalStack = 0;
export function hasActiveModal(): boolean {
  return modalStack > 0;
}

export function openCustomModal<T>(
  icon: string,
  title: string,
  buildBody: (bodyEl: HTMLElement, close: (val: T | null) => void) => void,
  buttons: Array<{ label: string; primary?: boolean; value: T | null }>,
  onKeyOverride?: (e: KeyboardEvent, close: (val: T | null) => void) => boolean
): Promise<T | null> {
  return openModalShell(
    icon,
    title,
    (body, closeRaw) => buildBody(body, closeRaw as (v: T | null) => void),
    buttons.map((b) => ({ label: b.label, primary: b.primary, value: b.value as unknown })),
    onKeyOverride
      ? (e, closeRaw) => onKeyOverride(e, closeRaw as (v: T | null) => void)
      : undefined
  ).then((v) => (v === null || v === undefined ? null : (v as T)));
}

function openModalShell(
  icon: string,
  title: string,
  buildBody: (bodyEl: HTMLElement, close: (val: unknown) => void) => void,
  buttons: Array<{ label: string; primary?: boolean; value: unknown }>,
  onKeyOverride?: (e: KeyboardEvent, close: (val: unknown) => void) => boolean
): Promise<unknown> {
  return new Promise((resolve) => {
    var prevFocus = document.activeElement as HTMLElement | null;
    modalStack++;

    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    var card = document.createElement('div');
    card.className = 'modal-card';
    backdrop.appendChild(card);

    var header = document.createElement('div');
    header.className = 'modal-header';
    header.innerHTML =
      '<div class="modal-title">' +
      (icon ? '<span style="color:#dc303a;margin-right:10px;">' + escapeHtml(icon) + '</span>' : '') +
      escapeHtml(title) +
      '</div>';
    card.appendChild(header);

    var body = document.createElement('div');
    body.className = 'modal-body';
    card.appendChild(body);

    var footer = document.createElement('div');
    footer.className = 'modal-footer';
    card.appendChild(footer);

    var closed = false;
    var close = (val: unknown) => {
      if (closed) return;
      closed = true;
      modalStack = Math.max(0, modalStack - 1);
      window.removeEventListener('keydown', keyHandler, true);
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      if (prevFocus && document.body.contains(prevFocus)) {
        focusElement(prevFocus);
      }
      resolve(val);
    };

    for (var i = 0; i < buttons.length; i++) {
      ((btnSpec: { label: string; primary?: boolean; value: unknown }) => {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tv-btn' + (btnSpec.primary ? ' primary' : '');
        btn.textContent = btnSpec.label;
        btn.addEventListener('click', () => close(btnSpec.value));
        footer.appendChild(btn);
      })(buttons[i]);
    }

    buildBody(body, close);
    document.body.appendChild(backdrop);

    var keyHandler = (e: KeyboardEvent) => {
      // Only handle key events inside top-most modal
      if (backdrop !== document.querySelector('.modal-backdrop:last-of-type')) return;
      if (isBackKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        markBackHandled();
        close(null);
        return;
      }
      if (onKeyOverride && onKeyOverride(e, close)) return;

      var code = e.keyCode || e.which;
      if (code === TV_KEYS.LEFT) {
        if (moveSpatialFocus(card, 'left')) e.preventDefault();
      } else if (code === TV_KEYS.RIGHT) {
        if (moveSpatialFocus(card, 'right')) e.preventDefault();
      } else if (code === TV_KEYS.UP) {
        if (moveSpatialFocus(card, 'up')) e.preventDefault();
      } else if (code === TV_KEYS.DOWN) {
        if (moveSpatialFocus(card, 'down')) e.preventDefault();
      }
      e.stopPropagation();
    };

    window.addEventListener('keydown', keyHandler, true);

    window.setTimeout(() => {
      var initialFocus =
        (card.querySelector('.menu-option.checked') as HTMLElement) ||
        (card.querySelector('input, textarea, .menu-option, .pin-key, .tv-btn') as HTMLElement);
      focusElement(initialFocus);
    }, 10);
  });
}

export function showMessage(
  icon: string,
  title: string,
  bodyText: string,
  buttonLabel?: string
): Promise<void> {
  return openModalShell(
    icon,
    title,
    (body) => {
      var pre = document.createElement('div');
      pre.style.whiteSpace = 'pre-wrap';
      pre.style.color = '#f5f7fa';
      pre.style.fontSize = '16px';
      pre.style.lineHeight = '1.5';
      pre.textContent = bodyText;
      body.appendChild(pre);
    },
    [{ label: buttonLabel || 'OK', primary: true, value: true }]
  ).then(() => undefined);
}

export function showConfirm(
  icon: string,
  title: string,
  bodyText: string,
  confirmLabel: string,
  cancelLabel?: string
): Promise<boolean> {
  return openModalShell(
    icon,
    title,
    (body) => {
      var p = document.createElement('div');
      p.style.whiteSpace = 'pre-wrap';
      p.style.color = '#f5f7fa';
      p.style.fontSize = '16px';
      p.style.lineHeight = '1.5';
      p.textContent = bodyText;
      body.appendChild(p);
    },
    [
      { label: cancelLabel || 'Cancel', value: false },
      { label: confirmLabel, primary: true, value: true }
    ]
  ).then((v) => v === true);
}

export function showResumeDialog(
  icon: string,
  title: string,
  bodyText: string,
  resumeLabel: string,
  restartLabel: string
): Promise<'resume' | 'restart' | null> {
  return openModalShell(
    icon,
    title,
    (body) => {
      var p = document.createElement('div');
      p.style.whiteSpace = 'pre-wrap';
      p.style.color = '#f5f7fa';
      p.style.fontSize = '16px';
      p.style.lineHeight = '1.5';
      p.textContent = bodyText;
      body.appendChild(p);
    },
    [
      { label: '← Cancel', value: null },
      { label: restartLabel, value: 'restart' },
      { label: resumeLabel, primary: true, value: 'resume' }
    ]
  ).then((v) => (v === 'resume' || v === 'restart' ? v : null));
}

export function showMenu(
  icon: string,
  title: string,
  options: Array<{ label: string; badge?: string; checked?: boolean }>,
  cancelLabel?: string
): Promise<number | null> {
  return openModalShell(
    icon,
    title,
    (body, close) => {
      for (var i = 0; i < options.length; i++) {
        ((idx: number, opt: { label: string; badge?: string; checked?: boolean }) => {
          var row = document.createElement('button');
          row.type = 'button';
          row.className = 'menu-option' + (opt.checked ? ' checked' : '');
          var left = document.createElement('span');
          left.textContent = opt.label;
          row.appendChild(left);
          if (opt.badge) {
            var right = document.createElement('span');
            right.className = 'text-muted';
            right.style.fontSize = '13px';
            right.textContent = opt.badge;
            row.appendChild(right);
          } else if (opt.checked) {
            var chk = document.createElement('span');
            chk.textContent = '✓';
            row.appendChild(chk);
          }
          row.addEventListener('click', () => close(idx));
          body.appendChild(row);
        })(i, options[i]);
      }
    },
    [{ label: cancelLabel || 'Close', value: null }]
  ).then((v) => (typeof v === 'number' ? v : null));
}

export function showPrompt(
  icon: string,
  title: string,
  subtitle: string,
  initialValue: string,
  options?: { multiline?: boolean; placeholder?: string; confirmLabel?: string }
): Promise<string | null> {
  var inputRef: HTMLInputElement | HTMLTextAreaElement | null = null;
  var opts = options || {};
  return openModalShell(
    icon,
    title,
    (body) => {
      if (subtitle) {
        var sub = document.createElement('div');
        sub.style.color = '#9da7b5';
        sub.style.fontSize = '14px';
        sub.style.marginBottom = '10px';
        sub.textContent = subtitle;
        body.appendChild(sub);
      }
      if (opts.multiline) {
        var ta = document.createElement('textarea');
        ta.className = 'tv-input';
        ta.rows = 8;
        ta.value = initialValue || '';
        ta.placeholder = opts.placeholder || '';
        inputRef = ta;
        body.appendChild(ta);
      } else {
        var inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'tv-input';
        inp.value = initialValue || '';
        inp.placeholder = opts.placeholder || '';
        inputRef = inp;
        body.appendChild(inp);
      }
    },
    [
      { label: 'Cancel', value: '__CANCEL__' },
      { label: opts.confirmLabel || 'Save', primary: true, value: '__OK__' }
    ]
  ).then((v) => {
    if (v === '__OK__' && inputRef) return inputRef.value;
    return null;
  });
}

export function showPinKeypad(title: string, subtitle: string): Promise<string | null> {
  var pin = '';
  var dots: HTMLElement[] = [];

  var syncDots = () => {
    for (var i = 0; i < 4; i++) {
      if (!dots[i]) continue;
      if (i < pin.length) {
        dots[i].textContent = '●';
        dots[i].className = 'pin-dot filled';
      } else {
        dots[i].textContent = '';
        dots[i].className = 'pin-dot';
      }
    }
  };

  return openModalShell(
    '🔒',
    title,
    (body, close) => {
      if (subtitle) {
        var sub = document.createElement('div');
        sub.style.color = '#9da7b5';
        sub.style.fontSize = '14px';
        sub.style.textAlign = 'center';
        sub.textContent = subtitle;
        body.appendChild(sub);
      }

      var dotsRow = document.createElement('div');
      dotsRow.className = 'pin-dots';
      for (var d = 0; d < 4; d++) {
        var dot = document.createElement('div');
        dot.className = 'pin-dot';
        dots.push(dot);
        dotsRow.appendChild(dot);
      }
      body.appendChild(dotsRow);

      var rows = [
        ['1', '2', '3'],
        ['4', '5', '6'],
        ['7', '8', '9'],
        ['⌫', '0', '✕']
      ];
      var grid = document.createElement('div');
      grid.className = 'pin-grid';

      var pressKey = (k: string) => {
        if (k === '✕') {
          close(null);
          return;
        }
        if (k === '⌫') {
          if (pin.length > 0) pin = pin.slice(0, -1);
          syncDots();
          return;
        }
        if (pin.length < 4) {
          pin += k;
          syncDots();
          if (pin.length === 4) {
            window.setTimeout(() => close(pin), 120);
          }
        }
      };

      for (var r = 0; r < rows.length; r++) {
        var rowEl = document.createElement('div');
        rowEl.className = 'pin-grid-row';
        for (var c = 0; c < rows[r].length; c++) {
          ((lbl: string) => {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pin-key';
            btn.textContent = lbl;
            btn.addEventListener('click', () => pressKey(lbl));
            rowEl.appendChild(btn);
          })(rows[r][c]);
        }
        grid.appendChild(rowEl);
      }
      body.appendChild(grid);
    },
    [{ label: 'Cancel', value: null }],
    (e, close) => {
      // Allow physical number keys 0-9 too
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        if (pin.length < 4) {
          pin += e.key;
          syncDots();
          if (pin.length === 4) window.setTimeout(() => close(pin), 120);
        }
        return true;
      }
      return false;
    }
  ).then((v) => (typeof v === 'string' && v.length === 4 ? v : null));
}

export function showChoiceDialog<T extends string>(
  icon: string,
  title: string,
  message: string,
  choices: Array<{ label: string; value: T; primary?: boolean }>
): Promise<T | null> {
  return openModalShell(
    icon,
    title,
    (body) => {
      var msg = document.createElement('div');
      msg.style.whiteSpace = 'pre-wrap';
      msg.style.color = '#d5dce6';
      msg.style.fontSize = '15px';
      msg.style.lineHeight = '1.45';
      msg.textContent = message;
      body.appendChild(msg);
    },
    choices.map((c) => ({ label: c.label, value: c.value as unknown, primary: !!c.primary }))
  ).then((v) => (typeof v === 'string' ? (v as T) : null));
}

export function showFreeStreamsNoticeDialog(
  currentFast: boolean,
  startupMode: boolean
): Promise<boolean | null> {
  var msg =
    'Canadian IPTV does not host, upload, or guarantee broadcast rights for any Free TV streams. ' +
    'It only aggregates known open and free US & Canada community sources (Free-TV/IPTV and iptv-org).\n\n' +
    '• Public / FTA Only: Direct US & Canadian public broadcasters only (e.g., CBC, CPAC, TVO, Knowledge Network, PBS, NASA TV).\n' +
    '• Community FAST Sources: Categorized US & Canadian Pluto TV, Samsung TV Plus, Plex, Roku & Xumo feeds by service and country. ' +
    'These rely on third-party redirects, may be geo-restricted, or can stop working under provider Terms of Use.\n' +
    '• Excluded: Tubi TV is excluded because its streams use DRM/token protection. Public-domain movies & shows live in Free VOD (Archive.org).\n\n' +
    (startupMode
      ? 'Choose which Free TV sources to load (you can change this anytime in Settings):'
      : 'Current mode: ' +
        (currentFast ? 'All Open + FAST Sources' : 'Public / FTA Broadcasters Only'));
  return showChoiceDialog<'fast' | 'public'>('ⓘ', 'Free Streams & Open Sources', msg, [
    { label: 'PUBLIC / FTA ONLY', value: 'public', primary: !startupMode && !currentFast },
    { label: 'ALL OPEN + FAST', value: 'fast', primary: startupMode || currentFast }
  ]).then((choice) => {
    if (choice === 'fast') return true;
    if (choice === 'public') return false;
    return null;
  });
}
