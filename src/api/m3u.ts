import { ChannelItem, FreeTvCatalog, ProviderCategory } from '../types';
import {
  FREE_SOURCES,
  FREE_TV_CANADA_MD_URL,
  IPTV_ORG_CATEGORY_ORDER,
  IPTV_ORG_CATEGORY_URL
} from '../store/constants';
import { channelSortKey, compareNormalizedKeys } from '../store/helpers';
import { AppStorage } from '../store/storage';
import { httpGetText } from './http';

export interface ParsedM3uResult {
  epgUrl: string;
  entries: Array<{
    name: string;
    group: string;
    url: string;
    logo: string;
    tvgId: string;
  }>;
}

function m3uAttr(line: string, key: string): string {
  var marker = key + '="';
  var start = line.indexOf(marker);
  if (start === -1) return '';
  start += marker.length;
  var end = line.indexOf('"', start);
  return end === -1 ? '' : line.slice(start, end);
}

export function parseM3uContent(text: string, defaultGroup: string): ParsedM3uResult {
  var lines = (text || '').split(/\r?\n/);
  var epgUrl = '';
  var entries: ParsedM3uResult['entries'] = [];

  var curName = '';
  var curGroup = defaultGroup;
  var curLogo = '';
  var curTvgId = '';

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    if (line.indexOf('#EXTM3U') === 0) {
      epgUrl = m3uAttr(line, 'url-tvg') || m3uAttr(line, 'x-tvg-url') || epgUrl;
      continue;
    }
    if (line.indexOf('#EXTINF:') === 0) {
      curLogo = m3uAttr(line, 'tvg-logo');
      curTvgId = m3uAttr(line, 'tvg-id');
      var gt = m3uAttr(line, 'group-title');
      curGroup = gt || defaultGroup;
      var comma = line.lastIndexOf(',');
      curName = comma >= 0 ? line.slice(comma + 1).trim() : '';
      continue;
    }
    if (line.charAt(0) === '#') continue;
    if (/^https?:\/\//i.test(line)) {
      entries.push({
        name: curName || 'Channel ' + (entries.length + 1),
        group: curGroup || defaultGroup,
        url: line,
        logo: curLogo,
        tvgId: curTvgId
      });
      curName = '';
      curGroup = defaultGroup;
      curLogo = '';
      curTvgId = '';
    }
  }

  return { epgUrl: epgUrl, entries: entries };
}

export function parseFreeTvMarkdown(mdText: string): ParsedM3uResult['entries'] {
  var out: ParsedM3uResult['entries'] = [];
  var lines = (mdText || '').split(/\r?\n/);
  var currentSubGroup = 'Canada';

  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i].trim();
    var hMatch = raw.match(/<h[23][^>]*>([^<]+)<\/h[23]>/i);
    if (hMatch) {
      currentSubGroup = hMatch[1].trim();
      continue;
    }
    if (raw.charAt(0) !== '|') continue;
    if (raw.indexOf('](http') === -1) continue;

    var cols = raw.split('|');
    if (cols.length < 4) continue;
    var nameCol = (cols[2] || '').replace(/\[[^\]]*\]\([^)]*\)/g, '').replace(/[📺🔴🔓]/g, '').trim();
    var streamMatch = raw.match(/\[[^\]]*>\s*[^\]]*\]\((https?:\/\/[^)\s]+)\)/);
    if (!streamMatch) streamMatch = raw.match(/\((https?:\/\/[^)\s]+\.m3u8[^)\s]*)\)/i);
    if (!streamMatch) continue;
    var logoMatch = raw.match(/<img[^>]+src="([^"]+)"/i);

    if (nameCol) {
      out.push({
        name: nameCol,
        group: 'Canada • ' + currentSubGroup,
        url: streamMatch[1],
        logo: logoMatch ? logoMatch[1] : '',
        tvgId: ''
      });
    }
  }

  return out;
}

const FREE_CACHE_KEY = 'free_tv_catalog_v1';
const FREE_TTL_MS = 2 * 3600 * 1000;

export async function loadFreeTvCatalog(
  storage: AppStorage,
  forceRefresh: boolean
): Promise<FreeTvCatalog> {
  if (!forceRefresh) {
    var cached = await storage.getCache<FreeTvCatalog>(FREE_CACHE_KEY);
    if (cached && cached.channels && cached.channels.length > 0 && Date.now() - cached.savedAt < FREE_TTL_MS) {
      return cached;
    }
  }

  var urlToIndex: Record<string, number> = {};
  var channels: ChannelItem[] = [];
  var catMembership: Record<string, Set<string>> = {};
  var reachedSources = 0;

  var addChannel = (
    name: string,
    sourceLabel: string,
    url: string,
    logo: string,
    primaryCatId: string
  ) => {
    var key = url.trim();
    if (!key) return;
    if (!catMembership[key]) catMembership[key] = new Set<string>();
    catMembership[key].add(primaryCatId);

    if (typeof urlToIndex[key] === 'number') {
      var existing = channels[urlToIndex[key]];
      if (!existing.logo && logo) existing.logo = logo;
      return;
    }
    urlToIndex[key] = channels.length;
    channels.push({
      name: name,
      category: sourceLabel,
      url: key,
      logo: logo,
      streamId: '',
      hasCatchup: false,
      epgChannelId: '',
      sourceLabel: sourceLabel,
      primaryCatId: primaryCatId
    });
  };

  // Load Free-TV Canada Markdown (fallback to M3U8 playlist filtered to canada)
  try {
    var mdText = await httpGetText(FREE_TV_CANADA_MD_URL, 12000);
    var mdEntries = parseFreeTvMarkdown(mdText);
    if (mdEntries.length > 0) {
      reachedSources++;
      for (var m = 0; m < mdEntries.length; m++) {
        var e = mdEntries[m];
        addChannel(e.name, FREE_SOURCES[0].label, e.url, e.logo, FREE_SOURCES[0].id);
      }
    }
  } catch (_e) {
    try {
      var m3uFallback = await httpGetText(FREE_SOURCES[0].url, 12000);
      var parsed = parseM3uContent(m3uFallback, FREE_SOURCES[0].label);
      reachedSources++;
      for (var f = 0; f < parsed.entries.length; f++) {
        var ent = parsed.entries[f];
        if (!ent.group || ent.group.toLowerCase().indexOf('canada') !== -1) {
          addChannel(ent.name, FREE_SOURCES[0].label, ent.url, ent.logo, FREE_SOURCES[0].id);
        }
      }
    } catch (_e2) {
      // skip
    }
  }

  // Load remaining iptv-org lists in parallel safely
  var restPromises = FREE_SOURCES.slice(1).map((src) =>
    httpGetText(src.url, 15000)
      .then((txt) => ({ src: src, txt: txt }))
      .catch(() => null)
  );
  var restResults = await Promise.all(restPromises);
  for (var r = 0; r < restResults.length; r++) {
    var res = restResults[r];
    if (!res) continue;
    reachedSources++;
    var m3u = parseM3uContent(res.txt, res.src.label);
    for (var j = 0; j < m3u.entries.length; j++) {
      var item = m3u.entries[j];
      addChannel(item.name, res.src.label, item.url, item.logo, res.src.id);
    }
  }

  // Overlay iptv-org genres index.category.m3u for English genre categorization
  var catUrlToGenre: Record<string, string[]> = {};
  try {
    var idxText = await httpGetText(IPTV_ORG_CATEGORY_URL, 16000);
    var catParsed = parseM3uContent(idxText, 'General');
    for (var c = 0; c < catParsed.entries.length; c++) {
      var ce = catParsed.entries[c];
      if (!catUrlToGenre[ce.url]) catUrlToGenre[ce.url] = [];
      var groups = ce.group.split(';');
      for (var g = 0; g < groups.length; g++) {
        var gName = groups[g].trim();
        if (gName && catUrlToGenre[ce.url].indexOf(gName) === -1) {
          catUrlToGenre[ce.url].push(gName);
        }
      }
    }
  } catch (_ignored) {
    // category overlay optional
  }

  var categories: ProviderCategory[] = [];
  var catCounts: Record<string, number> = {};
  for (var sIdx = 0; sIdx < FREE_SOURCES.length; sIdx++) {
    categories.push({ id: FREE_SOURCES[sIdx].id, name: FREE_SOURCES[sIdx].label });
    catCounts[FREE_SOURCES[sIdx].id] = 0;
  }

  var genrePresent: Record<string, boolean> = {};
  for (var chIdx = 0; chIdx < channels.length; chIdx++) {
    var ch = channels[chIdx];
    var set = catMembership[ch.url];
    if (catUrlToGenre[ch.url]) {
      var genres = catUrlToGenre[ch.url];
      for (var gi = 0; gi < genres.length; gi++) {
        var genreId = 'genre_' + genres[gi];
        set.add(genreId);
        genrePresent[genres[gi]] = true;
      }
    }
    set.forEach((cid) => {
      catCounts[cid] = (catCounts[cid] || 0) + 1;
    });
  }

  for (var oi = 0; oi < IPTV_ORG_CATEGORY_ORDER.length; oi++) {
    var gTitle = IPTV_ORG_CATEGORY_ORDER[oi];
    if (genrePresent[gTitle]) {
      categories.push({ id: 'genre_' + gTitle, name: gTitle });
    }
  }

  var descending = !!storage.getSettings().sort_descending;
  channels.sort((a, b) => {
    var cmp = compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
    return descending ? -cmp : cmp;
  });

  var membershipRecord: Record<string, string[]> = {};
  var mKeys = Object.keys(catMembership);
  for (var mk = 0; mk < mKeys.length; mk++) {
    membershipRecord[mKeys[mk]] = Array.from(catMembership[mKeys[mk]]);
  }

  var result: FreeTvCatalog = {
    channels: channels,
    categories: categories,
    catMembership: membershipRecord,
    catCounts: catCounts,
    reachedSources: reachedSources,
    savedAt: Date.now()
  };

  if (channels.length > 0) {
    await storage.setCache(FREE_CACHE_KEY, result);
  }
  return result;
}
