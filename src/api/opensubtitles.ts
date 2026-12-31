import { PlaylistSource, SubtitleStyleMode } from '../types';
import { normalizeServerUrl } from '../store/helpers';
import { httpGetJson, httpGetText } from './http';

export interface SubtitleLanguageOption {
  code: string;
  label: string;
}

export const SUB_LANG_OPTIONS: SubtitleLanguageOption[] = [
  { code: 'eng', label: 'English' },
  { code: 'fre', label: 'French' },
  { code: 'spa', label: 'Spanish' },
  { code: 'por', label: 'Portuguese' },
  { code: 'ger', label: 'German' },
  { code: 'ita', label: 'Italian' },
  { code: 'ara', label: 'Arabic' },
  { code: 'all', label: 'All Languages' }
];

export const SUB_SIZE_VALUES: number[] = [18, 24, 30, 36];

export const SUB_STYLE_LABELS: string[] = [
  'White Text + Outline (Default)',
  'White Text + Dark Box',
  'Yellow Cinema + Subtle Box'
];

export interface SubtitleVideoContext {
  rawTitle: string;
  streamUrl: string;
  cleanTitle: string;
  year: number;
  isSeries: boolean;
  season: number;
  episode: number;
  imdbId: string;
  xtreamVodId: string;
}

export interface TitleMatch {
  imdbId: string;
  name: string;
  year: number;
  type: 'movie' | 'series';
  score: number;
}

export interface OpenSubEntry {
  id: string;
  langCode: string;
  langName: string;
  url: string;
  detailLabel: string;
}

export interface OpenSubSearchBundle {
  queryContext: SubtitleVideoContext;
  titleMatches: TitleMatch[];
  activeMatch: TitleMatch | null;
  subtitles: OpenSubEntry[];
  sourceUsed: string;
  errorMessage: string | null;
}

export interface SubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface SubtitleHintRecord {
  yearHint?: string;
  imdbHint?: string;
  isSeries?: boolean;
}

var urlHintRegistry: Record<string, SubtitleHintRecord> = {};

export function normalizeImdbId(raw: string): string {
  var t = (raw || '').trim().toLowerCase();
  if (/^tt\d{5,10}$/.test(t)) return t;
  if (/^\d{5,10}$/.test(t)) return 'tt' + t;
  return '';
}

export function extractYearFromString(raw: string): number {
  var m = (raw || '').match(/\b(19\d{2}|20[0-3]\d)\b/);
  return m ? parseInt(m[1], 10) || 0 : 0;
}

export function registerVodSubtitleHints(url: string, hint: SubtitleHintRecord): void {
  if (!url) return;
  var prev = urlHintRegistry[url] || {};
  urlHintRegistry[url] = {
    yearHint: hint.yearHint || prev.yearHint || '',
    imdbHint: hint.imdbHint || prev.imdbHint || '',
    isSeries: typeof hint.isSeries === 'boolean' ? hint.isSeries : prev.isSeries
  };
}

export function getVodSubtitleHints(url: string): SubtitleHintRecord {
  return (url && urlHintRegistry[url]) || {};
}

export function getLanguageLabel(codeRaw: string): string {
  var c = (codeRaw || 'eng').toLowerCase();
  for (var i = 0; i < SUB_LANG_OPTIONS.length; i++) {
    if (SUB_LANG_OPTIONS[i].code === c) return SUB_LANG_OPTIONS[i].label;
  }
  return mapLanguageName(c);
}

export function mapLanguageName(codeRaw: string): string {
  var c = (codeRaw || '').trim().toLowerCase();
  if (c === 'eng' || c === 'en') return 'English';
  if (c === 'fre' || c === 'fra' || c === 'fr') return 'French';
  if (c === 'spa' || c === 'es') return 'Spanish';
  if (c === 'por' || c === 'pt' || c === 'pob') return 'Portuguese';
  if (c === 'ger' || c === 'deu' || c === 'de') return 'German';
  if (c === 'ita' || c === 'it') return 'Italian';
  if (c === 'ara' || c === 'ar') return 'Arabic';
  if (c === 'dut' || c === 'nld' || c === 'nl') return 'Dutch';
  if (c === 'rus' || c === 'ru') return 'Russian';
  if (c === 'tur' || c === 'tr') return 'Turkish';
  if (c === 'pol' || c === 'pl') return 'Polish';
  if (c === 'jpn' || c === 'ja') return 'Japanese';
  if (c === 'kor' || c === 'ko') return 'Korean';
  if (c === 'chi' || c === 'zho' || c === 'zh') return 'Chinese';
  if (c === 'hin' || c === 'hi') return 'Hindi';
  if (c === 'swe' || c === 'sv') return 'Swedish';
  if (c === 'nor' || c === 'no') return 'Norwegian';
  if (c === 'dan' || c === 'da') return 'Danish';
  if (c === 'fin' || c === 'fi') return 'Finnish';
  if (c === 'rum' || c === 'ron' || c === 'ro') return 'Romanian';
  if (c === 'gre' || c === 'ell' || c === 'el') return 'Greek';
  if (c === 'heb' || c === 'he') return 'Hebrew';
  if (c === 'all') return 'All Languages';
  return c ? c.toUpperCase() : 'Unknown';
}

export function matchesPreferredLanguage(langRaw: string, prefLangRaw: string): boolean {
  var pref = (prefLangRaw || 'eng').trim().toLowerCase();
  if (!pref || pref === 'all') return true;
  var lang = (langRaw || '').trim().toLowerCase();
  if (!lang) return false;
  if (lang === pref) return true;
  if (pref === 'fre' && (lang === 'fra' || lang === 'fr')) return true;
  if (pref === 'eng' && lang === 'en') return true;
  if (pref === 'spa' && lang === 'es') return true;
  if (pref === 'por' && (lang === 'pt' || lang === 'pob' || lang === 'pt-br')) return true;
  if (pref === 'ger' && (lang === 'deu' || lang === 'de')) return true;
  if (pref === 'ita' && lang === 'it') return true;
  if (pref === 'ara' && lang === 'ar') return true;
  return false;
}

export function normalizeTitle(input: string): string {
  var s = (input || '').toLowerCase();
  s = s.replace(/[\u00C0-\u024F]/g, function (ch) {
    var map: Record<string, string> = {
      '\u00E0': 'a', '\u00E1': 'a', '\u00E2': 'a', '\u00E4': 'a', '\u00E7': 'c',
      '\u00E8': 'e', '\u00E9': 'e', '\u00EA': 'e', '\u00EB': 'e', '\u00EE': 'i',
      '\u00EF': 'i', '\u00F1': 'n', '\u00F4': 'o', '\u00F6': 'o', '\u00F9': 'u',
      '\u00FB': 'u', '\u00FC': 'u'
    };
    return map[ch] || ch;
  });
  s = s.replace(/&/g, ' and ');
  s = s.replace(/[^a-z0-9]+/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

export function parseSubtitleVideoContext(
  rawTitle: string,
  streamUrl: string,
  yearHint?: string,
  imdbHint?: string,
  forceSeries?: boolean
): SubtitleVideoContext {
  var t = (rawTitle || '').trim();
  var u = (streamUrl || '').trim();

  var imdb = '';
  if (imdbHint && /^tt\d{5,10}$/i.test(imdbHint.trim())) {
    imdb = imdbHint.trim().toLowerCase();
  } else {
    var mImdb = (t + ' ' + u).match(/\b(tt\d{5,10})\b/i);
    if (mImdb) imdb = mImdb[1].toLowerCase();
  }

  var xtreamVodId = '';
  var mVod = u.match(/\/movie\/[^/]+\/[^/]+\/(\d+)(?:\.[a-z0-9]{2,5})?(?:$|\?)/i);
  if (mVod) xtreamVodId = mVod[1];

  var fileName = '';
  var slash = u.lastIndexOf('/');
  if (slash >= 0 && slash + 1 < u.length) {
    fileName = u.slice(slash + 1);
    var qm = fileName.indexOf('?');
    if (qm >= 0) fileName = fileName.slice(0, qm);
    try {
      fileName = decodeURIComponent(fileName);
    } catch (_e) {
      // keep raw
    }
  }

  var probe = t + (fileName && !/^\d+\.[a-z0-9]{2,5}$/i.test(fileName) ? ' ' + fileName : '');
  var probeNorm = probe.replace(/[._]+/g, ' ');

  var isSeries = !!forceSeries || /\/series\//i.test(u);
  var season = 0;
  var episode = 0;

  var mSxe = probeNorm.match(/\b[Ss](\d{1,2})[\s_-]*[Ee](\d{1,3})\b/);
  if (mSxe) {
    isSeries = true;
    season = parseInt(mSxe[1], 10) || 1;
    episode = parseInt(mSxe[2], 10) || 1;
  } else {
    var mX = probeNorm.match(/\b(\d{1,2})x(\d{1,3})\b/);
    if (mX) {
      isSeries = true;
      season = parseInt(mX[1], 10) || 1;
      episode = parseInt(mX[2], 10) || 1;
    } else {
      var mSe = probeNorm.match(/\bS(?:eason)?\s*(\d{1,2})\b.*?\bE(?:p(?:isode)?)?\s*(\d{1,3})\b/i);
      if (mSe) {
        isSeries = true;
        season = parseInt(mSe[1], 10) || 1;
        episode = parseInt(mSe[2], 10) || 1;
      } else if (isSeries) {
        var mEp = probeNorm.match(/\bE(\d{1,3})\b/i);
        if (mEp) {
          season = 1;
          episode = parseInt(mEp[1], 10) || 1;
        }
      }
    }
  }

  var year = 0;
  if (yearHint) year = extractYearFromString(yearHint);
  if (year === 0) {
    var ym = probeNorm.match(/[\[(]?(19\d{2}|20[0-3]\d)[\])]?/);
    if (ym) year = parseInt(ym[1], 10) || 0;
  }

  var work = t;
  var bulletIdx = work.indexOf('•');
  if (isSeries && bulletIdx > 0) {
    work = work.slice(0, bulletIdx);
  }
  work = work.replace(/^[A-Z]{2,3}\s*[:|\-\u2502]\s*/i, '');
  work = work.replace(/\.([A-Za-z0-9])/g, ' $1').replace(/_/g, ' ');
  if (isSeries) {
    work = work.replace(/[\s([_-]*[Ss]\d{1,2}[\s._-]*[Ee]\d{1,3}.*$/, '');
    work = work.replace(/[\s([_-]*\d{1,2}x\d{1,3}.*$/i, '');
    work = work.replace(/\s+\bS(?:eason)?\s*\d{1,2}\b.*$/i, '');
  }
  work = work.replace(/[\[(]\s*(?:19\d{2}|20[0-3]\d)\s*[\])].*$/, '');
  work = work.replace(/\b(?:19\d{2}|20[0-3]\d)\b.*$/, '');
  work = work.replace(
    /\s+(?:2160p|1080p|720p|480p|4k|uhd|fhd|hd|sd|hdr|web[\s.-]?dl|webrip|bluray|bdrip|dvdrip|hdtv|x264|x265|hevc|h\.?264|h\.?265|aac|ac3|eac3|dts|10bit|multi|dual|subbed|dubbed|mp4|mkv|avi|mov|m3u8|ts|wmv)\b.*$/i,
    ''
  );
  work = work.replace(/[([{\-_:|]+/g, ' ').replace(/[)\]}]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!work) work = t;

  return {
    rawTitle: t,
    streamUrl: u,
    cleanTitle: work,
    year: year,
    isSeries: isSeries,
    season: isSeries ? Math.max(1, season) : 0,
    episode: isSeries ? Math.max(0, episode) : 0,
    imdbId: imdb,
    xtreamVodId: xtreamVodId
  };
}

export function scoreTitleCandidate(
  queryNorm: string,
  queryYear: number,
  expectSeries: boolean,
  candName: string,
  candYear: number,
  candType: string
): number {
  var candNorm = normalizeTitle(candName);
  if (!candNorm) return 0;
  var score = 0;

  if (queryNorm === candNorm) {
    score += 100;
  } else if (candNorm.indexOf(queryNorm) === 0 || queryNorm.indexOf(candNorm) === 0) {
    score += 72;
  } else {
    var qTokens = queryNorm.split(/\s+/);
    var cTokens = candNorm.split(/\s+/);
    var hits = 0;
    for (var qi = 0; qi < qTokens.length; qi++) {
      if (!qTokens[qi]) continue;
      for (var ci = 0; ci < cTokens.length; ci++) {
        if (qTokens[qi] === cTokens[ci]) {
          hits++;
          break;
        }
      }
    }
    if (hits === 0) return 0;
    score += Math.floor((hits * 60) / Math.max(qTokens.length, cTokens.length));
  }

  if (queryYear > 0 && candYear > 0) {
    var diff = Math.abs(queryYear - candYear);
    if (diff === 0) score += 22;
    else if (diff === 1) score += 10;
    else if (diff > 4) score -= 18;
  }

  if (expectSeries && candType === 'series') score += 14;
  else if (!expectSeries && candType === 'movie') score += 14;

  return Math.max(0, score);
}

export function parseCinemetaCandidates(
  rawJson: string,
  queryTitle: string,
  queryYear: number,
  expectSeries: boolean
): TitleMatch[] {
  var parsed: { metas?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(rawJson) as { metas?: Array<Record<string, unknown>> };
  } catch (_e) {
    return [];
  }
  var metas = parsed && Array.isArray(parsed.metas) ? parsed.metas : [];
  var qNorm = normalizeTitle(queryTitle);
  var out: TitleMatch[] = [];

  for (var i = 0; i < metas.length; i++) {
    var m = metas[i];
    if (!m) continue;
    var imdb = String(m.imdb_id || m.id || '').trim().toLowerCase();
    var name = String(m.name || '').trim();
    if (!/^tt\d+$/.test(imdb) || !name) continue;
    var rawType = String(m.type || '').trim().toLowerCase();
    var cType: 'movie' | 'series' = rawType === 'series' ? 'series' : 'movie';
    var y = extractYearFromString(String(m.releaseInfo || m.year || ''));
    var sc = scoreTitleCandidate(qNorm, queryYear, expectSeries, name, y, cType);
    if (sc <= 0 && i < 3) sc = 25 - i * 5;
    out.push({ imdbId: imdb, name: name, year: y, type: cType, score: sc });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export function parseImdbSuggestionCandidates(
  rawJson: string,
  queryTitle: string,
  queryYear: number,
  expectSeries: boolean
): TitleMatch[] {
  var parsed: { d?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(rawJson) as { d?: Array<Record<string, unknown>> };
  } catch (_e) {
    return [];
  }
  var list = parsed && Array.isArray(parsed.d) ? parsed.d : [];
  var qNorm = normalizeTitle(queryTitle);
  var out: TitleMatch[] = [];

  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!item) continue;
    var id = String(item.id || '').trim().toLowerCase();
    var name = String(item.l || '').trim();
    if (!/^tt\d+$/.test(id) || !name) continue;
    var qid = String(item.qid || item.q || '').toLowerCase();
    var cType: 'movie' | 'series' = qid.indexOf('tv') >= 0 || qid.indexOf('series') >= 0 ? 'series' : 'movie';
    var y = Number(item.y || 0) || 0;
    var sc = scoreTitleCandidate(qNorm, queryYear, expectSeries, name, y, cType);
    if (sc <= 0 && i < 3) sc = 20 - i * 4;
    out.push({ imdbId: id, name: name, year: y, type: cType, score: sc });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export function parseOpenSubtitlesV3Entries(rawJson: string, prefLang: string): OpenSubEntry[] {
  var parsed: { subtitles?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(rawJson) as { subtitles?: Array<Record<string, unknown>> };
  } catch (_e) {
    return [];
  }
  var subs = parsed && Array.isArray(parsed.subtitles) ? parsed.subtitles : [];
  var seenUrl: Record<string, boolean> = {};
  var rawList: Array<{ entry: OpenSubEntry; pref: boolean; order: number }> = [];

  for (var i = 0; i < subs.length; i++) {
    var row = subs[i];
    if (!row) continue;
    var url = String(row.url || '').trim();
    if (!url || !/^https?:\/\//i.test(url) || seenUrl[url]) continue;
    seenUrl[url] = true;

    var langCode = String(row.lang || '').trim().toLowerCase();
    var id = String(row.id || 'sub_' + i).trim();
    var langName = mapLanguageName(langCode);

    var detail = '';
    var slash = url.lastIndexOf('/');
    var tail = slash >= 0 ? url.slice(slash + 1) : '';
    var qm = tail.indexOf('?');
    if (qm >= 0) tail = tail.slice(0, qm);
    if (/^\d+\.(srt|vtt|sub)$/i.test(tail)) {
      detail = tail.split('.').pop()!.toUpperCase() + ' • ID ' + (id || tail.split('.')[0]);
    } else if (tail) {
      detail = tail.length > 44 ? tail.slice(0, 44) + '…' : tail;
    }

    rawList.push({
      entry: {
        id: id,
        langCode: langCode,
        langName: langName,
        url: url,
        detailLabel: detail
      },
      pref: matchesPreferredLanguage(langCode, prefLang),
      order: i
    });
  }

  rawList.sort((a, b) => {
    if (a.pref !== b.pref) return a.pref ? -1 : 1;
    return a.order - b.order;
  });

  var out: OpenSubEntry[] = [];
  for (var k = 0; k < rawList.length; k++) out.push(rawList[k].entry);
  return out;
}

export async function searchOpenSubtitles(
  ctx: SubtitleVideoContext,
  prefLang: string,
  xtreamSource: PlaylistSource | null,
  explicitImdbId?: string
): Promise<OpenSubSearchBundle> {
  var imdb = (explicitImdbId || ctx.imdbId || '').trim().toLowerCase();
  var sourceUsed = imdb ? 'Direct IMDb' : '';
  var allMatches: TitleMatch[] = [];

  if (!imdb && ctx.xtreamVodId && xtreamSource && xtreamSource.server && xtreamSource.user) {
    try {
      var srv = normalizeServerUrl(xtreamSource.server);
      var infoUrl =
        srv +
        '/player_api.php?username=' +
        encodeURIComponent(xtreamSource.user) +
        '&password=' +
        encodeURIComponent(xtreamSource.pass) +
        '&action=get_vod_info&vod_id=' +
        encodeURIComponent(ctx.xtreamVodId);
      var vodInfo = await httpGetJson<{ info?: Record<string, unknown> }>(infoUrl, 7000);
      if (vodInfo && vodInfo.info) {
        var inf = vodInfo.info;
        var found = normalizeImdbId(String(inf.imdb_id || inf.imdb || inf.tmdb_id || ''));
        if (/^tt\d{5,10}$/.test(found)) {
          imdb = found;
          sourceUsed = 'Xtream VOD metadata';
        }
      }
    } catch (_ignored) {
      // fallback cleanly to Cinemeta / IMDb
    }
  }

  if (!imdb && ctx.cleanTitle) {
    var types: Array<'movie' | 'series'> = ctx.isSeries ? ['series', 'movie'] : ['movie', 'series'];
    for (var ti = 0; ti < types.length; ti++) {
      var tp = types[ti];
      try {
        var cUrl =
          'https://v3-cinemeta.strem.io/catalog/' +
          tp +
          '/top/search=' +
          encodeURIComponent(ctx.cleanTitle) +
          '.json';
        var cRaw = await httpGetText(cUrl, 9000);
        var foundMatches = parseCinemetaCandidates(cRaw, ctx.cleanTitle, ctx.year, ctx.isSeries);
        for (var fi = 0; fi < foundMatches.length; fi++) {
          if (!allMatches.some((x) => x.imdbId === foundMatches[fi].imdbId)) {
            allMatches.push(foundMatches[fi]);
          }
        }
      } catch (_ignored) {
        // continue
      }
    }

    if (allMatches.length === 0 || allMatches[0].score < 60) {
      try {
        var sugUrl =
          'https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(ctx.cleanTitle) + '.json';
        var sRaw = await httpGetText(sugUrl, 9000);
        var imdbSug = parseImdbSuggestionCandidates(sRaw, ctx.cleanTitle, ctx.year, ctx.isSeries);
        for (var si = 0; si < imdbSug.length; si++) {
          if (!allMatches.some((x) => x.imdbId === imdbSug[si].imdbId)) {
            allMatches.push(imdbSug[si]);
          }
        }
      } catch (_ignored) {
        // ignore
      }
    }

    allMatches.sort((a, b) => b.score - a.score);
    if (allMatches.length > 0) {
      imdb = allMatches[0].imdbId;
      sourceUsed = allMatches[0].type === 'series' ? 'Cinemeta / IMDb Series' : 'Cinemeta / IMDb Movie';
    }
  }

  if (!imdb) {
    return {
      queryContext: ctx,
      titleMatches: allMatches,
      activeMatch: null,
      subtitles: [],
      sourceUsed: '',
      errorMessage: 'Could not automatically match an IMDb title. Tap Edit Search to refine title or year.'
    };
  }

  var activeMatch: TitleMatch | null = null;
  for (var mi = 0; mi < allMatches.length; mi++) {
    if (allMatches[mi].imdbId === imdb) {
      activeMatch = allMatches[mi];
      break;
    }
  }
  if (!activeMatch) {
    activeMatch = {
      imdbId: imdb,
      name: ctx.cleanTitle || ctx.rawTitle,
      year: ctx.year,
      type: ctx.isSeries ? 'series' : 'movie',
      score: 100
    };
  }

  var useSeries = ctx.isSeries && ctx.episode > 0;
  var osType = useSeries ? 'series' : 'movie';
  var idParam = useSeries
    ? imdb + ':' + Math.max(1, ctx.season) + ':' + Math.max(1, ctx.episode)
    : imdb;
  var osUrl = 'https://opensubtitles-v3.strem.io/subtitles/' + osType + '/' + encodeURIComponent(idParam) + '.json';

  try {
    var osRaw = await httpGetText(osUrl, 12000);
    var entries = parseOpenSubtitlesV3Entries(osRaw, prefLang);
    if (entries.length === 0 && useSeries) {
      // Fallback: if Cinemeta flagged series or episode lookup missed, surface message cleanly
    }
    return {
      queryContext: ctx,
      titleMatches: allMatches,
      activeMatch: activeMatch,
      subtitles: entries,
      sourceUsed: sourceUsed,
      errorMessage: entries.length === 0 ? 'No subtitles found on OpenSubtitles v3 for ' + activeMatch.name + '.' : null
    };
  } catch (err) {
    return {
      queryContext: ctx,
      titleMatches: allMatches,
      activeMatch: activeMatch,
      subtitles: [],
      sourceUsed: sourceUsed,
      errorMessage: 'OpenSubtitles v3 request failed: ' + (err instanceof Error ? err.message : String(err))
    };
  }
}

function parseTimestampMs(raw: string): number {
  var s = raw.trim().replace(',', '.');
  var m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return -1;
  var h = m[1] ? parseInt(m[1], 10) || 0 : 0;
  var min = parseInt(m[2], 10) || 0;
  var sec = parseInt(m[3], 10) || 0;
  var msStr = m[4] || '0';
  while (msStr.length < 3) msStr += '0';
  var ms = parseInt(msStr.slice(0, 3), 10) || 0;
  return ((h * 3600) + (min * 60) + sec) * 1000 + ms;
}

function cleanCueLineText(raw: string): string {
  var s = (raw || '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<\/?[a-z0-9][^>]*>/gi, '')
    .trim();
  return s;
}

export function parseSubtitleCues(rawContent: string): SubtitleCue[] {
  var cleaned = (rawContent || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  var lines = cleaned.split('\n');
  var cues: SubtitleCue[] = [];
  var i = 0;

  while (i < lines.length) {
    var line = lines[i].trim();
    if (!line || /^WEBVTT\b/i.test(line) || /^NOTE\b/i.test(line) || /^STYLE\b/i.test(line)) {
      i++;
      continue;
    }

    var arrowIdx = line.indexOf('-->');
    if (arrowIdx === -1 && i + 1 < lines.length && lines[i + 1].indexOf('-->') !== -1) {
      i++;
      line = lines[i].trim();
      arrowIdx = line.indexOf('-->');
    }

    if (arrowIdx !== -1) {
      var leftPart = line.slice(0, arrowIdx).trim().split(/\s+/)[0];
      var rightPart = line.slice(arrowIdx + 3).trim().split(/\s+/)[0];
      var startMs = parseTimestampMs(leftPart);
      var endMs = parseTimestampMs(rightPart);
      i++;
      var textLines: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') {
        var cLine = cleanCueLineText(lines[i]);
        if (cLine) textLines.push(cLine);
        i++;
      }
      if (startMs >= 0 && endMs > startMs && textLines.length > 0) {
        cues.push({
          startMs: startMs,
          endMs: endMs,
          text: textLines.join('\n')
        });
      }
    } else {
      i++;
    }
  }

  cues.sort((a, b) => a.startMs - b.startMs);
  return cues;
}

export async function fetchAndParseSubtitleCues(entry: OpenSubEntry): Promise<SubtitleCue[]> {
  var raw = await httpGetText(entry.url, 15000);
  var trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (/^<!doctype\b|^<html\b/i.test(trimmed)) {
    throw new Error('Subtitle source returned HTML error page instead of SRT/VTT text.');
  }
  var cues = parseSubtitleCues(raw);
  if (cues.length === 0) {
    throw new Error('Downloaded subtitle contained no readable dialogue cues.');
  }
  return cues;
}

export function findActiveSubtitleText(cues: SubtitleCue[], positionMs: number, offsetMs: number): string {
  if (!cues || cues.length === 0) return '';
  var effectiveTime = positionMs - offsetMs;
  if (effectiveTime < 0) effectiveTime = 0;

  // Binary search for last cue with startMs <= effectiveTime
  var lo = 0;
  var hi = cues.length - 1;
  var matchIdx = -1;
  while (lo <= hi) {
    var mid = (lo + hi) >> 1;
    if (cues[mid].startMs <= effectiveTime) {
      matchIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (matchIdx < 0) return '';

  // Check overlapping cues around matchIdx
  var activeLines: string[] = [];
  var back = Math.max(0, matchIdx - 3);
  for (var i = back; i <= Math.min(cues.length - 1, matchIdx + 1); i++) {
    if (cues[i].startMs <= effectiveTime && effectiveTime <= cues[i].endMs) {
      activeLines.push(cues[i].text);
    }
  }
  return activeLines.join('\n');
}

export function formatSyncOffsetLabel(offsetMs: number): string {
  if (!offsetMs) return '0.0s';
  var sec = (offsetMs / 1000).toFixed(1);
  return (offsetMs > 0 ? '+' : '') + sec + 's';
}

export function subtitleTextSizeCssPx(sp: number, is720p: boolean): number {
  var base = Math.max(18, Math.min(36, sp || 24));
  // 24sp -> ~42px on 1080p TV, ~28px on 720p TV
  var px1080 = Math.round(base * 1.75);
  return is720p ? Math.round(px1080 * 0.67) : px1080;
}

export function subtitleStyleClassName(mode?: SubtitleStyleMode): string {
  if (mode === 1) return 'sub-style-box';
  if (mode === 2) return 'sub-style-yellow';
  return 'sub-style-outline';
}
