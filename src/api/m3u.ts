import { ChannelItem, FreeTvCatalog, ProviderCategory } from '../types';
import {
  FAST_FREE_SOURCES,
  FREE_SOURCES,
  FREE_TV_CANADA_MD_URL,
  IPTV_ORG_CATEGORY_ORDER,
  IPTV_ORG_CATEGORY_URL,
  IPTV_ORG_LANGUAGE_URL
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
    lang?: string;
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
  var curLang = '';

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
      curLang = m3uAttr(line, 'tvg-language');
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
        tvgId: curTvgId,
        lang: curLang
      });
      curName = '';
      curGroup = defaultGroup;
      curLogo = '';
      curTvgId = '';
      curLang = '';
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

    if (nameCol && !isWebPageStreamUrl(nameCol, streamMatch[1])) {
      out.push({
        name: nameCol,
        group: 'Canada • ' + currentSubGroup,
        url: streamMatch[1],
        logo: logoMatch ? logoMatch[1] : '',
        tvgId: '',
        lang: currentSubGroup
      });
    }
  }

  return out;
}

const FREE_CACHE_KEY = 'free_tv_catalog_v5';
const FREE_TTL_MS = 2 * 3600 * 1000;

function isWebPageStreamUrl(name: string, url: string): boolean {
  if (name && name.indexOf('Ⓨ') !== -1) return true;
  var low = (url || '').toLowerCase();
  return (
    low.indexOf('youtube.com/') !== -1 ||
    low.indexOf('youtu.be/') !== -1 ||
    low.indexOf('twitch.tv/') !== -1 ||
    low.indexOf('dailymotion.com/') !== -1
  );
}

function isTubiUrl(lowerUrl: string): boolean {
  return (
    lowerUrl.indexOf('tubi.io') !== -1 ||
    lowerUrl.indexOf('tubi.video') !== -1 ||
    lowerUrl.indexOf('tubitv.com') !== -1
  );
}

function isClassicTvOrGameShowFreeChannel(
  chName: string,
  groupTitle: string,
  sourceLabel: string
): boolean {
  var gLow = (groupTitle || '').toLowerCase();
  if (gLow.indexOf('music') !== -1) return false;
  var hay = ((chName || '') + ' ' + (groupTitle || '') + ' ' + (sourceLabel || '')).toLowerCase();
  if (
    hay.indexOf('stingray') !== -1 ||
    hay.indexOf('vevo') !== -1 ||
    hay.indexOf('mtv classic') !== -1 ||
    hay.indexOf('classic rock') !== -1 ||
    hay.indexOf('classical') !== -1 ||
    hay.indexOf('classica (') !== -1
  ) {
    return false;
  }
  return (
    hay.indexOf('game show') !== -1 ||
    hay.indexOf('price is right') !== -1 ||
    hay.indexOf('barker era') !== -1 ||
    hay.indexOf('jeopardy') !== -1 ||
    hay.indexOf('wheel of fortune') !== -1 ||
    hay.indexOf('family feud') !== -1 ||
    hay.indexOf('sitcom') !== -1 ||
    hay.indexOf('tv land') !== -1 ||
    hay.indexOf('cheers') !== -1 ||
    hay.indexOf('frasier') !== -1 ||
    hay.indexOf('married with children') !== -1 ||
    hay.indexOf('family ties') !== -1 ||
    hay.indexOf("three's company") !== -1 ||
    hay.indexOf('happy days') !== -1 ||
    hay.indexOf('90210') !== -1 ||
    hay.indexOf('degrassi') !== -1 ||
    hay.indexOf('i love lucy') !== -1 ||
    hay.indexOf('beverly hillbillies') !== -1 ||
    hay.indexOf('andy griffith') !== -1 ||
    hay.indexOf("hogan's heroes") !== -1 ||
    hay.indexOf('love boat') !== -1 ||
    hay.indexOf('matlock') !== -1 ||
    hay.indexOf('perry mason') !== -1 ||
    hay.indexOf('twilight zone') !== -1 ||
    hay.indexOf('doctor who classic') !== -1 ||
    hay.indexOf('midsomer murders') !== -1 ||
    hay.indexOf('johnny carson') !== -1 ||
    hay.indexOf('carol burnett') !== -1 ||
    hay.indexOf('pbs retro') !== -1 ||
    hay.indexOf('classic tv') !== -1 ||
    hay.indexOf('retro action') !== -1 ||
    hay.indexOf('retro crime') !== -1 ||
    hay.indexOf('retro kid') !== -1 ||
    hay.indexOf('90s kids') !== -1 ||
    hay.indexOf("90's kids") !== -1 ||
    hay.indexOf('90s throwback') !== -1 ||
    hay.indexOf('80s rewind') !== -1 ||
    hay.indexOf('70s cinema') !== -1 ||
    hay.indexOf('bet classics') !== -1 ||
    hay.indexOf('bet throwbacks') !== -1 ||
    hay.indexOf('cinevault 80s') !== -1 ||
    hay.indexOf('cinevault westerns') !== -1 ||
    hay.indexOf('classic movie') !== -1 ||
    hay.indexOf('classic cinema') !== -1
  );
}

function classifyFastFreeStream(
  streamUrl: string,
  chName: string,
  fallbackSrcId: string
): { catId: string; label: string } | null {
  if (!streamUrl) return null;
  var low = streamUrl.toLowerCase();
  if (isTubiUrl(low)) return { catId: 'BLOCKED_TUBI', label: '' };

  if (fallbackSrcId && fallbackSrcId.indexOf('fast_') === 0) {
    for (var fi = 0; fi < FAST_FREE_SOURCES.length; fi++) {
      if (FAST_FREE_SOURCES[fi].id === fallbackSrcId) {
        return { catId: FAST_FREE_SOURCES[fi].id, label: FAST_FREE_SOURCES[fi].label };
      }
    }
  }

  var nameLow = ' ' + (chName || '').toLowerCase() + ' ';
  var region = '';
  if (
    fallbackSrcId === 'iptvorg_ca' ||
    fallbackSrcId === 'freetv_ca' ||
    low.indexOf('-ca.') !== -1 ||
    low.indexOf('-ca/') !== -1 ||
    low.indexOf('samsungca') !== -1 ||
    nameLow.indexOf(' canada') !== -1 ||
    nameLow.indexOf(' (ca)') !== -1
  ) {
    region = 'ca';
  } else if (
    low.indexOf('-uk.') !== -1 ||
    low.indexOf('-gb.') !== -1 ||
    low.indexOf('-uk/') !== -1 ||
    low.indexOf('samsunguk') !== -1 ||
    low.indexOf('-au.') !== -1 ||
    low.indexOf('-au/') !== -1 ||
    low.indexOf('samsungau') !== -1 ||
    nameLow.indexOf(' (uk)') !== -1 ||
    nameLow.indexOf(' uk ') !== -1 ||
    nameLow.indexOf(' australia') !== -1 ||
    nameLow.indexOf(' (au)') !== -1
  ) {
    return { catId: 'BLOCKED_FOREIGN', label: '' };
  } else if (
    fallbackSrcId === 'iptvorg_us' ||
    low.indexOf('-us.') !== -1 ||
    low.indexOf('-us-') !== -1 ||
    low.indexOf('-us/') !== -1 ||
    low.indexOf('samsungus') !== -1 ||
    low.indexOf('rokuus') !== -1 ||
    nameLow.indexOf(' usa') !== -1 ||
    nameLow.indexOf(' (us)') !== -1
  ) {
    region = 'us';
  }

  var effectiveRegion = region || (fallbackSrcId && fallbackSrcId.indexOf('ca') !== -1 ? 'ca' : 'us');

  if (
    low.indexOf('jmp2.uk/plu-') !== -1 ||
    low.indexOf('pluto.tv/') !== -1 ||
    low.indexOf('i.mjh.nz/plutotv') !== -1 ||
    low.indexOf('-pluto.') !== -1 ||
    low.indexOf('-pluto/') !== -1
  ) {
    return effectiveRegion === 'ca'
      ? { catId: 'fast_pluto_ca', label: '🇨🇦 Pluto TV (Canada)' }
      : { catId: 'fast_pluto_us', label: '🇺🇸 Pluto TV (USA)' };
  }
  if (
    low.indexOf('samsung.wurl.tv') !== -1 ||
    low.indexOf('jmp2.uk/stvp-') !== -1 ||
    low.indexOf('samsungca') !== -1 ||
    low.indexOf('samsungus') !== -1 ||
    low.indexOf('samsungheadend') !== -1 ||
    low.indexOf('-samsung.') !== -1
  ) {
    return effectiveRegion === 'ca'
      ? { catId: 'fast_samsung_ca', label: '🇨🇦 Samsung TV Plus (Canada)' }
      : { catId: 'fast_samsung_us', label: '🇺🇸 Samsung TV Plus (USA)' };
  }
  if (
    low.indexOf('.plex.wurl.tv') !== -1 ||
    low.indexOf('/dist/plex/') !== -1 ||
    low.indexOf('-plex/') !== -1 ||
    low.indexOf('-plex.') !== -1 ||
    low.indexOf('-plex-us') !== -1 ||
    low.indexOf('-plex-ca') !== -1
  ) {
    return { catId: 'fast_plex_us', label: '🇺🇸 Plex Live TV (USA)' };
  }
  if (
    low.indexOf('.roku.wurl.tv') !== -1 ||
    low.indexOf('/dist/roku/') !== -1 ||
    low.indexOf('-roku/') !== -1 ||
    low.indexOf('-roku.') !== -1 ||
    low.indexOf('circle-roku') !== -1
  ) {
    return { catId: 'fast_roku_us', label: '🇺🇸 Roku Channel (USA)' };
  }
  if (
    low.indexOf('.xumo.wurl.tv') !== -1 ||
    low.indexOf('/dist/xumo/') !== -1 ||
    low.indexOf('-xumo-') !== -1 ||
    low.indexOf('-xumo.') !== -1 ||
    low.indexOf('-xumo/') !== -1
  ) {
    return { catId: 'fast_xumo_us', label: '🇺🇸 Xumo (USA)' };
  }
  return null;
}

export async function loadFreeTvCatalog(
  storage: AppStorage,
  forceRefresh: boolean
): Promise<FreeTvCatalog> {
  var includeFast = !!storage.getSettings().include_fast_free_sources;
  if (!forceRefresh) {
    var cached = await storage.getCache<FreeTvCatalog>(FREE_CACHE_KEY);
    if (
      cached &&
      cached.channels &&
      cached.channels.length > 0 &&
      cached.includeFast === includeFast &&
      !!cached.catLangCounts &&
      Date.now() - cached.savedAt < FREE_TTL_MS
    ) {
      return cached;
    }
  }

  var urlToIndex: Record<string, number> = {};
  var channels: ChannelItem[] = [];
  var catMembership: Record<string, Set<string>> = {};
  var channelLangSets: Record<string, Set<string>> = {};
  var reachedSources = 0;

  var addLangTokens = (key: string, rawLang?: string) => {
    if (!rawLang) return;
    var parts = rawLang.split(';');
    for (var pi = 0; pi < parts.length; pi++) {
      var clean = parts[pi].trim();
      if (clean && clean.toLowerCase() !== 'undefined') {
        if (!channelLangSets[key]) channelLangSets[key] = new Set<string>();
        channelLangSets[key].add(clean);
      }
    }
  };

  var addChannel = (
    name: string,
    sourceLabel: string,
    url: string,
    logo: string,
    primaryCatId: string,
    langHint?: string
  ) => {
    var key = url.trim();
    if (!key || isWebPageStreamUrl(name, key)) return;
    var fastInfo = classifyFastFreeStream(key, name, primaryCatId);
    if (fastInfo) {
      if (fastInfo.catId === 'BLOCKED_TUBI' || fastInfo.catId === 'BLOCKED_FOREIGN' || !includeFast) return;
      primaryCatId = fastInfo.catId;
      sourceLabel = fastInfo.label;
    }

    if (langHint) addLangTokens(key, langHint);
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

  // Start fetching iptv-org category & language indexes in parallel with country playlists
  var catIndexPromise = httpGetText(IPTV_ORG_CATEGORY_URL, 16000).catch(() => '');
  var langIndexPromise = httpGetText(IPTV_ORG_LANGUAGE_URL, 16000).catch(() => '');

  // Load Free-TV Canada Markdown (fallback to M3U8 playlist filtered to canada)
  try {
    var mdText = await httpGetText(FREE_TV_CANADA_MD_URL, 12000);
    var mdEntries = parseFreeTvMarkdown(mdText);
    if (mdEntries.length > 0) {
      reachedSources++;
      for (var m = 0; m < mdEntries.length; m++) {
        var e = mdEntries[m];
        addChannel(e.name, FREE_SOURCES[0].label, e.url, e.logo, FREE_SOURCES[0].id, e.lang);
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
          addChannel(ent.name, FREE_SOURCES[0].label, ent.url, ent.logo, FREE_SOURCES[0].id, ent.lang);
        }
      }
    } catch (_e2) {
      // skip
    }
  }

  // When FAST sources are enabled, fetch Service+Country playlists first so primary labels stay exact
  if (includeFast) {
    var fastPromises = FAST_FREE_SOURCES.map((fsrc) =>
      httpGetText(fsrc.url, 15000)
        .then((txt) => ({ src: fsrc, txt: txt }))
        .catch(() => null)
    );
    var fastResults = await Promise.all(fastPromises);
    for (var fr = 0; fr < fastResults.length; fr++) {
      var fres = fastResults[fr];
      if (!fres) continue;
      reachedSources++;
      var fm3u = parseM3uContent(fres.txt, fres.src.label);
      for (var fj = 0; fj < fm3u.entries.length; fj++) {
        var fitem = fm3u.entries[fj];
        addChannel(fitem.name, fres.src.label, fitem.url, fitem.logo, fres.src.id, fitem.lang);
      }
    }
  }

  // Load remaining iptv-org country/language lists in parallel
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
      addChannel(item.name, res.src.label, item.url, item.logo, res.src.id, item.lang || '');
    }
  }

  // Overlay iptv-org genres index.category.m3u & index.language.m3u strictly for matching URLs
  var catUrlToGenre: Record<string, string[]> = {};
  var idxTexts = await Promise.all([catIndexPromise, langIndexPromise]);
  var idxText = idxTexts[0];
  var langIdxText = idxTexts[1];
  if (idxText) {
    var catLines = idxText.split(/\r?\n/);
    var curGrp = '';
    for (var cl = 0; cl < catLines.length; cl++) {
      var cline = catLines[cl].trim();
      if (!cline) continue;
      if (cline.indexOf('#EXTINF:') === 0) {
        curGrp = m3uAttr(cline, 'group-title');
        continue;
      }
      if (cline.charAt(0) === '#') continue;
      if (typeof urlToIndex[cline] === 'number' && curGrp) {
        if (!catUrlToGenre[cline]) catUrlToGenre[cline] = [];
        var cgroups = curGrp.split(';');
        for (var cg = 0; cg < cgroups.length; cg++) {
          var gName = cgroups[cg].trim();
          if (gName && catUrlToGenre[cline].indexOf(gName) === -1) {
            catUrlToGenre[cline].push(gName);
          }
        }
      }
      curGrp = '';
    }
  }
  if (langIdxText) {
    var langLines = langIdxText.split(/\r?\n/);
    var curLangGrp = '';
    for (var ll = 0; ll < langLines.length; ll++) {
      var lline = langLines[ll].trim();
      if (!lline) continue;
      if (lline.indexOf('#EXTINF:') === 0) {
        curLangGrp = m3uAttr(lline, 'group-title');
        continue;
      }
      if (lline.charAt(0) === '#') continue;
      if (typeof urlToIndex[lline] === 'number' && curLangGrp) {
        addLangTokens(lline, curLangGrp);
      }
      curLangGrp = '';
    }
  }

  var catCounts: Record<string, number> = {};
  var rawCatLangs: Record<string, Record<string, number>> = {};
  var genrePresent: Record<string, boolean> = {};
  for (var chIdx = 0; chIdx < channels.length; chIdx++) {
    var ch = channels[chIdx];
    var set = catMembership[ch.url];
    var chGenres = catUrlToGenre[ch.url];
    if (chGenres) {
      for (var gi = 0; gi < chGenres.length; gi++) {
        var genreId = 'genre_' + chGenres[gi];
        set.add(genreId);
        genrePresent[chGenres[gi]] = true;
      }
    }
    if (isClassicTvOrGameShowFreeChannel(ch.name, chGenres ? chGenres.join(' ') : '', ch.sourceLabel || '')) {
      set.add('classic_tv_games');
    }
    var lSet = channelLangSets[ch.url];
    var effectiveLangs = lSet && lSet.size > 0 ? Array.from(lSet) : ['Other / Unspecified'];
    set.forEach((cid) => {
      catCounts[cid] = (catCounts[cid] || 0) + 1;
      if (!rawCatLangs[cid]) rawCatLangs[cid] = {};
      for (var li = 0; li < effectiveLangs.length; li++) {
        var lName = effectiveLangs[li];
        rawCatLangs[cid][lName] = (rawCatLangs[cid][lName] || 0) + 1;
      }
    });
  }

  var catLangCounts: Record<string, Array<{ lang: string; count: number }>> = {};
  var langCatKeys = Object.keys(rawCatLangs);
  for (var lci = 0; lci < langCatKeys.length; lci++) {
    var lcCid = langCatKeys[lci];
    var langObj = rawCatLangs[lcCid];
    var lNames = Object.keys(langObj);
    var langList: Array<{ lang: string; count: number }> = [];
    for (var lni = 0; lni < lNames.length; lni++) {
      langList.push({ lang: lNames[lni], count: langObj[lNames[lni]] });
    }
    langList.sort((a, b) => {
      var aOther = a.lang === 'Other / Unspecified';
      var bOther = b.lang === 'Other / Unspecified';
      if (aOther !== bOther) return aOther ? 1 : -1;
      if (b.count !== a.count) return b.count - a.count;
      return a.lang.toLowerCase() < b.lang.toLowerCase()
        ? -1
        : a.lang.toLowerCase() > b.lang.toLowerCase()
          ? 1
          : 0;
    });
    catLangCounts[lcCid] = langList;
  }

  var channelLangsRecord: Record<string, string[]> = {};
  var clKeys = Object.keys(channelLangSets);
  for (var cli = 0; cli < clKeys.length; cli++) {
    channelLangsRecord[clKeys[cli]] = Array.from(channelLangSets[clKeys[cli]]);
  }

  var categories: ProviderCategory[] = [];
  for (var sIdx = 0; sIdx < FREE_SOURCES.length; sIdx++) {
    categories.push({ id: FREE_SOURCES[sIdx].id, name: FREE_SOURCES[sIdx].label });
    if (typeof catCounts[FREE_SOURCES[sIdx].id] !== 'number') {
      catCounts[FREE_SOURCES[sIdx].id] = 0;
    }
  }
  if (includeFast) {
    for (var fsIdx = 0; fsIdx < FAST_FREE_SOURCES.length; fsIdx++) {
      var fCat = FAST_FREE_SOURCES[fsIdx];
      if ((catCounts[fCat.id] || 0) > 0) {
        categories.push({ id: fCat.id, name: fCat.label });
      }
    }
  }
  if ((catCounts['classic_tv_games'] || 0) > 0) {
    categories.push({ id: 'classic_tv_games', name: '📺  Classic TV & Game Shows' });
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
    includeFast: includeFast,
    channelLangs: channelLangsRecord,
    catLangCounts: catLangCounts,
    savedAt: Date.now()
  };

  if (channels.length > 0) {
    await storage.setCache(FREE_CACHE_KEY, result);
  }
  return result;
}
