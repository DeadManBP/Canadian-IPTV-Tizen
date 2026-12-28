// Chromium 69 (Tizen 5.5) safe DOM / Array helpers without globalThis

export function initPolyfills(): void {
  if (typeof Element !== 'undefined') {
    if (!Element.prototype.matches) {
      var proto = Element.prototype as unknown as {
        msMatchesSelector?: (s: string) => boolean;
        webkitMatchesSelector?: (s: string) => boolean;
      };
      Element.prototype.matches =
        proto.webkitMatchesSelector ||
        proto.msMatchesSelector ||
        function (this: Element, s: string): boolean {
          var matches = (this.ownerDocument || document).querySelectorAll(s);
          var i = matches.length;
          while (--i >= 0 && matches.item(i) !== this) {
            // loop
          }
          return i > -1;
        };
    }

    if (!Element.prototype.closest) {
      Element.prototype.closest = function (this: Element, s: string): Element | null {
        var el: Element | null = this;
        do {
          if (el.matches && el.matches(s)) return el;
          el = el.parentElement || (el.parentNode as Element | null);
        } while (el !== null && el.nodeType === 1);
        return null;
      };
    }
  }
}

export function safeText(val: unknown, fallback?: string): string {
  if (val === null || val === undefined) return fallback || '';
  var s = String(val);
  return s === 'null' || s === 'undefined' ? fallback || '' : s;
}

export function clamp(val: number, min: number, max: number): number {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}
