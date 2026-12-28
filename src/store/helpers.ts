import { OutputFormat, VodSortMode } from '../types';
import { VOD_SORT_OPTIONS } from './constants';

const ADULT_REGEX =
  /\b(xxx|adult|adults|porn|erotic|nsfw|18\+|xxx\+|playboy|brazzers|bangbros|penthouse|hustler)\b/i;

const PREFIX_REGEX =
  /^\s*(?:\[[A-Z0-9 _-]{2,12}\]|[A-Z]{2,5}\s*[|:\-/\u2502]\s*|CA\s*[|:\-]\s*|US\s*[|:\-]\s*|UK\s*[|:\-]\s*)/i;

const QUALITY_TOKENS =
  /\b(4k|uhd|fhd|hd|sd|hevc|h\.?265|h\.?264|60fps|50fps|raw|backup|alt|vip)\b/gi;

const FLOAT_NUM = /(\d+(?:[.,]\d+)?)/;
const ISO_DATE = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/;
const DMY_DATE = /(\d{1,2})[-/](\d{1,2})[-/](\d{4})/;
const BRACKET_YEAR = /\(\s*(19\d{2}|20\d{2})\s*\)|\[\s*(19\d{2}|20\d{2})\s*\]/g;
const LOOSE_YEAR = /\b(19\d{2}|20\d{2})\b/g;

export function isAdultGroup(groupName: string): boolean {
  if (!groupName) return false;
  return ADULT_REGEX.test(groupName);
}

export function stripGroupPrefix(groupName: string): string {
  if (!groupName) return '';
  var cleaned = groupName.replace(PREFIX_REGEX, '').trim();
  return cleaned.length > 0 ? cleaned : groupName.trim();
}

export function normalizeChannelName(name: string): string {
  if (!name) return '';
  var s = stripGroupPrefix(name)
    .replace(QUALITY_TOKENS, ' ')
    .replace(/[^a-zA-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return s;
}

export function channelSortKey(name: string): string {
  if (!name) return '';
  return stripGroupPrefix(name)
    .replace(/^[^a-zA-Z0-9]+/, '')
    .trim()
    .toLowerCase();
}

export function compareNormalizedKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function channelInitials(name: string): string {
  var clean = (name || 'TV').replace(/[^a-zA-Z0-9 ]+/g, ' ').trim();
  if (!clean) return 'TV';
  var parts = clean.split(/\s+/);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
}

export function rewriteLiveOutputFormat(url: string, format: OutputFormat): string {
  if (!url) return url;
  var lower = url.toLowerCase();
  if (lower.indexOf('/live/') === -1) return url;
  if (format === 'm3u8' && /\.ts(\?|$)/i.test(url)) {
    return url.replace(/\.ts(\?|$)/i, '.m3u8$1');
  }
  if (format === 'ts' && /\.m3u8(\?|$)/i.test(url)) {
    return url.replace(/\.m3u8(\?|$)/i, '.ts$1');
  }
  return url;
}

export function parseXtreamLiveCredentialsFromUrl(
  url: string
): { server: string; user: string; pass: string; streamId: string } | null {
  if (!url) return null;
  var m = url.match(/^(https?:\/\/[^/]+)\/(?:live\/)?([^/]+)\/([^/]+)\/(\d+)(?:\.(ts|m3u8))?(?:\?.*)?$/i);
  if (!m) return null;
  return {
    server: m[1],
    user: decodeURIComponent(m[2]),
    pass: decodeURIComponent(m[3]),
    streamId: m[4]
  };
}

export function decodeEpgText(raw: string): string {
  if (!raw) return '';
  var s = String(raw).trim();
  if (!s || s.toLowerCase() === 'null') return '';
  if (s.length >= 4 && s.length % 4 === 0 && /^[A-Za-z0-9+/=]+$/.test(s)) {
    try {
      var bin = atob(s);
      var bytes = new Uint8Array(bin.length);
      var printable = 0;
      for (var i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
        var code = bytes[i];
        if ((code >= 32 && code <= 126) || code === 9 || code === 10 || code === 13 || code >= 128) {
          printable++;
        }
      }
      if (printable === bin.length) {
        if (typeof TextDecoder !== 'undefined') {
          var decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes).trim();
          if (decoded.length > 0 && decoded.indexOf('\ufffd') === -1) return decoded;
        } else {
          return bin.trim();
        }
      }
    } catch (_ignored) {
      // plain string fallback
    }
  }
  return s;
}

export function formatDurationMs(ms: number): string {
  var totalSec = Math.max(0, Math.floor(ms / 1000));
  var hrs = Math.floor(totalSec / 3600);
  var mins = Math.floor((totalSec % 3600) / 60);
  var secs = totalSec % 60;
  var mm = mins < 10 ? '0' + mins : String(mins);
  var ss = secs < 10 ? '0' + secs : String(secs);
  if (hrs > 0) {
    return hrs + ':' + mm + ':' + ss;
  }
  return mins + ':' + ss;
}

export function extractFirstDouble(raw: string): number {
  if (!raw) return 0;
  var s = String(raw).trim();
  if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'n/a') return 0;
  var m = FLOAT_NUM.exec(s);
  if (!m) return 0;
  var v = parseFloat(m[1].replace(',', '.'));
  return isNaN(v) ? 0 : v;
}

export function normalizeRating10(ratingRaw: string, rating5Raw: string): string {
  var r = extractFirstDouble(ratingRaw);
  if (r <= 0) {
    var r5 = extractFirstDouble(rating5Raw);
    if (r5 > 0) r = r5 * 2;
  }
  if (r <= 0) return '';
  if (r > 10 && r <= 100) r = r / 10;
  if (r > 10) r = 10;
  return r.toFixed(1);
}

export function extractReleaseKeyAndYear(
  releaseDate: string,
  title: string,
  maxYear: number
): { releaseKey: number; releaseYear: number } {
  if (releaseDate && releaseDate.trim().length > 0) {
    var rd = releaseDate.trim();
    var iso = ISO_DATE.exec(rd);
    if (iso) {
      var y = parseInt(iso[1], 10);
      var m = parseInt(iso[2], 10);
      var d = parseInt(iso[3], 10);
      if (y >= 1920 && y <= maxYear && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return { releaseKey: y * 10000 + m * 100 + d, releaseYear: y };
      }
    }
    var dmy = DMY_DATE.exec(rd);
    if (dmy) {
      var a = parseInt(dmy[1], 10);
      var b = parseInt(dmy[2], 10);
      var yr = parseInt(dmy[3], 10);
      var mon = b > 12 ? a : b;
      var day = b > 12 ? b : a;
      if (yr >= 1920 && yr <= maxYear && mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
        return { releaseKey: yr * 10000 + mon * 100 + day, releaseYear: yr };
      }
    }
    LOOSE_YEAR.lastIndex = 0;
    var foundY = 0;
    var ym: RegExpExecArray | null;
    while ((ym = LOOSE_YEAR.exec(rd)) !== null) {
      var cand = parseInt(ym[1], 10);
      if (cand >= 1920 && cand <= maxYear) foundY = cand;
    }
    if (foundY > 0) return { releaseKey: foundY * 10000, releaseYear: foundY };
  }

  if (title) {
    BRACKET_YEAR.lastIndex = 0;
    var brFound = 0;
    var bm: RegExpExecArray | null;
    while ((bm = BRACKET_YEAR.exec(title)) !== null) {
      var by = parseInt(bm[1] || bm[2], 10);
      if (by >= 1920 && by <= maxYear) brFound = by;
    }
    if (brFound > 0) return { releaseKey: brFound * 10000, releaseYear: brFound };

    LOOSE_YEAR.lastIndex = 0;
    var tFound = 0;
    var lm: RegExpExecArray | null;
    while ((lm = LOOSE_YEAR.exec(title)) !== null) {
      var ly = parseInt(lm[1], 10);
      if (ly >= 1920 && ly <= maxYear) tFound = ly;
    }
    if (tFound > 0) return { releaseKey: tFound * 10000, releaseYear: tFound };
  }
  return { releaseKey: 0, releaseYear: 0 };
}

export function vodSortLabel(mode: VodSortMode): string {
  for (var i = 0; i < VOD_SORT_OPTIONS.length; i++) {
    if (VOD_SORT_OPTIONS[i].key === mode) return VOD_SORT_OPTIONS[i].label;
  }
  return 'Latest Releases';
}

export function parseUnixSecondsSafe(raw: string): number {
  if (!raw) return 0;
  var n = parseInt(String(raw).trim(), 10);
  if (isNaN(n) || n <= 0) return 0;
  if (n > 100000000000) n = Math.floor(n / 1000);
  return n;
}

export function normalizeServerUrl(raw: string): string {
  var s = (raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

export function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
