import {
  AppSettings,
  ChannelItem,
  EpgPair,
  EpgProgramme,
  PlaylistSource,
  ProviderCategory,
  ProviderLiveCatalog,
  SeriesDetail,
  SeriesEpisode,
  SeriesSeasonData,
  StreamVersionOption,
  VodCatalog,
  VodItem,
  VodSortEntry,
  VodSortMode
} from '../types';
import {
  channelSortKey,
  compareNormalizedKeys,
  decodeEpgText,
  extractFirstDouble,
  extractReleaseKeyAndYear,
  isAdultGroup,
  normalizeChannelName,
  normalizeRating10,
  normalizeServerUrl,
  parseUnixSecondsSafe,
  rewriteLiveOutputFormat,
  stripGroupPrefix
} from '../store/helpers';
import { AppStorage } from '../store/storage';
import { httpGetJson, httpGetText } from './http';
import { parseM3uContent } from './m3u';
import { extractYearFromString, normalizeImdbId, registerVodSubtitleHints } from './opensubtitles';

const LIVE_CACHE_KEY = 'provider_live_catalog_v2';
const VOD_SCHEMA_VERSION = 2;

var m3uRawCache: Record<string, { text: string; savedAt: number }> = {};
var m3uSeriesDetailMap: Record<string, SeriesDetail> = {};
var xtreamSeriesDetailCache: Record<string, { detail: SeriesDetail; savedAt: number }> = {};
const SERIES_DETAIL_TTL_MS = 15 * 60 * 1000;

export function invalidateVodRuntimeCaches(): void {
  m3uRawCache = {};
  m3uSeriesDetailMap = {};
  xtreamSeriesDetailCache = {};
}

export function invalidateSeriesDetailCache(seriesId?: string): void {
  if (!seriesId) {
    xtreamSeriesDetailCache = {};
    return;
  }
  var keys = Object.keys(xtreamSeriesDetailCache);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf(':' + seriesId) !== -1) {
      delete xtreamSeriesDetailCache[keys[i]];
    }
  }
}

async function fetchM3uRawCached(src: PlaylistSource, storage: AppStorage, forceRefresh: boolean): Promise<string> {
  var ttl = storage.getRefreshIntervalMs();
  var cached = m3uRawCache[src.id];
  if (!forceRefresh && cached && Date.now() - cached.savedAt < ttl) {
    return cached.text;
  }
  var txt = await httpGetText(src.m3uUrl, 25000);
  m3uRawCache[src.id] = { text: txt, savedAt: Date.now() };
  return txt;
}

interface ParsedM3uEpisodeMatch {
  seriesName: string;
  seasonNum: number;
  episodeNum: number;
  episodeTitle: string;
  ext: string;
}

function classifyM3uEpisode(name: string, group: string, url: string): ParsedM3uEpisodeMatch | null {
  var isSeriesUrl = /\/series\//i.test(url);
  var extMatch = url.match(/\.([a-z0-9]{2,5})(?:\?.*)?$/i);
  var ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';

  var mSxEx = name.match(/^(.*?)\bS(\d{1,2})\s*[-._ ]*E(\d{1,3})\b(.*)$/i);
  if (mSxEx) {
    var base1 = mSxEx[1].replace(/[-:|•._\s]+$/g, '').trim() || name;
    var tail1 = (mSxEx[4] || '').replace(/^[-:|•._\s]+/g, '').trim();
    return {
      seriesName: base1,
      seasonNum: parseInt(mSxEx[2], 10) || 1,
      episodeNum: parseInt(mSxEx[3], 10) || 1,
      episodeTitle: tail1 || 'Episode ' + (parseInt(mSxEx[3], 10) || 1),
      ext: ext
    };
  }

  var mAlt = name.match(/^(.*?)\b(\d{1,2})x(\d{1,3})\b(.*)$/i);
  if (mAlt) {
    var base2 = mAlt[1].replace(/[-:|•._\s]+$/g, '').trim() || name;
    var tail2 = (mAlt[4] || '').replace(/^[-:|•._\s]+/g, '').trim();
    return {
      seriesName: base2,
      seasonNum: parseInt(mAlt[2], 10) || 1,
      episodeNum: parseInt(mAlt[3], 10) || 1,
      episodeTitle: tail2 || 'Episode ' + (parseInt(mAlt[3], 10) || 1),
      ext: ext
    };
  }

  var mWord = name.match(/^(.*?)\bSeason\s*(\d{1,2})\b.*?\b(?:Episode|Ep\.?)\s*(\d{1,3})\b(.*)$/i);
  if (mWord) {
    var base3 = mWord[1].replace(/[-:|•._\s]+$/g, '').trim() || name;
    var tail3 = (mWord[4] || '').replace(/^[-:|•._\s]+/g, '').trim();
    return {
      seriesName: base3,
      seasonNum: parseInt(mWord[2], 10) || 1,
      episodeNum: parseInt(mWord[3], 10) || 1,
      episodeTitle: tail3 || 'Episode ' + (parseInt(mWord[3], 10) || 1),
      ext: ext
    };
  }

  if (isSeriesUrl || (/\b(series|tv shows?)\b/i.test(group) && /\.(mkv|mp4|avi|mov|flv|wmv)(\?|$)/i.test(url))) {
    return {
      seriesName: name.trim(),
      seasonNum: 1,
      episodeNum: 1,
      episodeTitle: name.trim(),
      ext: ext
    };
  }

  return null;
}

function isM3uMovieEntry(group: string, url: string): boolean {
  if (/\/movie\//i.test(url)) return true;
  if (/\b(vod|movies?|films?|cinema)\b/i.test(group) && /\.(mkv|mp4|avi|mov|flv|wmv)(\?|$)/i.test(url)) {
    return true;
  }
  return false;
}

export function buildCredentialsQuery(user: string, pass: string): string {
  return '?username=' + encodeURIComponent(user) + '&password=' + encodeURIComponent(pass);
}

export async function verifyXtreamAccount(
  serverRaw: string,
  user: string,
  pass: string
): Promise<{
  status: string;
  expiryDisplay: string;
  activeCons: string;
  maxCons: string;
  serverNormalized: string;
}> {
  var server = normalizeServerUrl(serverRaw);
  var url = server + '/player_api.php' + buildCredentialsQuery(user, pass);
  var resp = await httpGetJson<{
    user_info?: {
      auth?: number;
      status?: string;
      exp_date?: string | null;
      active_cons?: string | number;
      max_connections?: string | number;
    };
  }>(url, 12000);

  if (!resp || !resp.user_info || Number(resp.user_info.auth) === 0) {
    throw new Error('Authentication failed — check server URL, username, and password.');
  }

  var ui = resp.user_info;
  var expStr = 'Unlimited';
  if (ui.exp_date && ui.exp_date !== 'null') {
    var sec = parseUnixSecondsSafe(ui.exp_date);
    if (sec > 0) {
      var d = new Date(sec * 1000);
      expStr = d.toISOString().slice(0, 10);
    }
  }
  return {
    status: String(ui.status || 'Active'),
    expiryDisplay: expStr,
    activeCons: String(ui.active_cons !== undefined ? ui.active_cons : '0'),
    maxCons: String(ui.max_connections !== undefined ? ui.max_connections : '1'),
    serverNormalized: server
  };
}

export async function fetchProviderLiveCatalog(
  storage: AppStorage,
  forceRefresh: boolean
): Promise<ProviderLiveCatalog> {
  var enabled = storage.getEnabledPlaylists();
  if (enabled.length === 0) {
    return { categories: [], channels: [], savedAt: Date.now() };
  }

  var ttl = storage.getRefreshIntervalMs();
  if (!forceRefresh) {
    var cached = await storage.getCache<ProviderLiveCatalog>(LIVE_CACHE_KEY);
    if (cached && cached.channels && cached.channels.length > 0 && Date.now() - cached.savedAt < ttl) {
      return cached;
    }
  }

  var settings = storage.getSettings();
  var catsMap: Record<string, ProviderCategory> = {};
  var categories: ProviderCategory[] = [];
  var channels: ChannelItem[] = [];
  var seenUrl: Record<string, boolean> = {};

  for (var i = 0; i < enabled.length; i++) {
    var src = enabled[i];
    if (src.type === 'xtream' && src.server) {
      var server = normalizeServerUrl(src.server);
      var creds = buildCredentialsQuery(src.user, src.pass);
      var fmt = src.outputFormat || settings.live_output_format || 'ts';

      var rawCats: Array<{ category_id?: string | number; category_name?: string }> = [];
      try {
        rawCats = await httpGetJson<Array<{ category_id?: string | number; category_name?: string }>>(
          server + '/player_api.php' + creds + '&action=get_live_categories',
          15000
        );
      } catch (_ignored) {
        rawCats = [];
      }

      var idToName: Record<string, string> = {};
      if (Array.isArray(rawCats)) {
        for (var ci = 0; ci < rawCats.length; ci++) {
          var cId = String(rawCats[ci].category_id || '');
          var cName = String(rawCats[ci].category_name || '');
          if (!cId || !cName) continue;
          if (settings.hide_adult_groups && isAdultGroup(cName)) continue;
          idToName[cId] = settings.strip_group_prefixes ? stripGroupPrefix(cName) : cName;
          var keyId = src.id + ':' + cId;
          if (!catsMap[keyId]) {
            var catObj: ProviderCategory = { id: keyId, name: idToName[cId] };
            catsMap[keyId] = catObj;
            categories.push(catObj);
          }
        }
      }

      var streams = await httpGetJson<
        Array<{
          stream_id?: string | number;
          name?: string;
          stream_icon?: string;
          epg_channel_id?: string;
          category_id?: string | number;
          tv_archive?: string | number;
        }>
      >(server + '/player_api.php' + creds + '&action=get_live_streams', 28000);

      if (Array.isArray(streams)) {
        for (var si = 0; si < streams.length; si++) {
          var st = streams[si];
          var sid = String(st.stream_id || '');
          if (!sid) continue;
          var rawCatId = String(st.category_id || '');
          if (settings.hide_adult_groups && rawCatId && !idToName[rawCatId] && rawCats.length > 0) {
            continue;
          }
          var chUrl =
            server +
            '/live/' +
            encodeURIComponent(src.user) +
            '/' +
            encodeURIComponent(src.pass) +
            '/' +
            sid +
            '.' +
            fmt;
          if (seenUrl[chUrl]) continue;
          seenUrl[chUrl] = true;

          var catTitle = idToName[rawCatId] || 'Live TV';
          if (settings.hide_adult_groups && isAdultGroup(catTitle)) continue;

          var chName = String(st.name || 'Channel ' + sid);
          channels.push({
            name: chName,
            category: catTitle,
            url: chUrl,
            logo: st.stream_icon && st.stream_icon !== 'null' ? String(st.stream_icon) : '',
            streamId: sid,
            hasCatchup: Number(st.tv_archive || 0) === 1,
            epgChannelId: st.epg_channel_id ? String(st.epg_channel_id) : '',
            sourceLabel: src.name || 'Xtream',
            xtreamServer: server,
            xtreamUser: src.user,
            xtreamPass: src.pass,
            primaryCatId: src.id + ':' + rawCatId
          });
        }
      }
    } else if (src.type === 'm3u' && src.m3uUrl) {
      var m3uTxt = await fetchM3uRawCached(src, storage, forceRefresh);
      var parsed = parseM3uContent(m3uTxt, src.name || 'Playlist');
      for (var mi = 0; mi < parsed.entries.length; mi++) {
        var me = parsed.entries[mi];
        if (settings.hide_adult_groups && isAdultGroup(me.group)) continue;
        if (classifyM3uEpisode(me.name, me.group, me.url) || isM3uMovieEntry(me.group, me.url)) {
          continue;
        }
        var grpName = settings.strip_group_prefixes ? stripGroupPrefix(me.group) : me.group;
        var cid = src.id + ':m3u:' + grpName;
        if (!catsMap[cid]) {
          var mcObj: ProviderCategory = { id: cid, name: grpName };
          catsMap[cid] = mcObj;
          categories.push(mcObj);
        }
        var finalUrl = rewriteLiveOutputFormat(me.url, src.outputFormat || settings.live_output_format || 'ts');
        if (seenUrl[finalUrl]) continue;
        seenUrl[finalUrl] = true;
        channels.push({
          name: me.name,
          category: grpName,
          url: finalUrl,
          logo: me.logo,
          streamId: '',
          hasCatchup: false,
          epgChannelId: me.tvgId,
          sourceLabel: src.name || 'M3U',
          primaryCatId: cid
        });
      }
    }
  }

  var descending = !!settings.sort_descending;
  channels.sort((a, b) => {
    var cmp = compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
    return descending ? -cmp : cmp;
  });

  var catalog: ProviderLiveCatalog = {
    categories: categories,
    channels: channels,
    savedAt: Date.now()
  };
  if (channels.length > 0) {
    await storage.setCache(LIVE_CACHE_KEY, catalog);
  }
  return catalog;
}

export function findOtherChannelVersions(
  targetName: string,
  targetUrl: string,
  pools: ChannelItem[][]
): StreamVersionOption[] {
  var norm = normalizeChannelName(targetName);
  if (!norm) return [];
  var seen: Record<string, boolean> = {};
  seen[targetUrl] = true;
  var out: StreamVersionOption[] = [];

  for (var p = 0; p < pools.length; p++) {
    var list = pools[p];
    for (var i = 0; i < list.length; i++) {
      var ch = list[i];
      if (seen[ch.url]) continue;
      if (normalizeChannelName(ch.name) === norm) {
        seen[ch.url] = true;
        out.push({
          name: ch.name,
          url: ch.url,
          sourceLabel: ch.sourceLabel || ch.category || 'Stream'
        });
      }
    }
  }
  return out;
}

export async function fetchXtreamVodCatalog(
  source: PlaylistSource,
  series: boolean,
  storage: AppStorage,
  forceRefresh: boolean
): Promise<VodCatalog> {
  var server = normalizeServerUrl(source.server);
  var cacheKey = 'vod_' + (series ? 'series_' : 'movies_') + source.id;
  var ttl = storage.getRefreshIntervalMs();

  if (!forceRefresh) {
    var cached = await storage.getCache<VodCatalog>(cacheKey);
    if (
      cached &&
      cached.schemaVersion >= VOD_SCHEMA_VERSION &&
      cached.items &&
      cached.items.length > 0 &&
      Date.now() - cached.savedAt < ttl
    ) {
      return cached;
    }
  }

  var creds = buildCredentialsQuery(source.user, source.pass);
  var catAction = series ? 'get_series_categories' : 'get_vod_categories';
  var itemAction = series ? 'get_series' : 'get_vod_streams';

  var rawCats: Array<{ category_id?: string | number; category_name?: string }> = [];
  try {
    rawCats = await httpGetJson(server + '/player_api.php' + creds + '&action=' + catAction, 15000);
  } catch (_ignored) {
    rawCats = [];
  }

  var categories: ProviderCategory[] = [];
  if (Array.isArray(rawCats)) {
    for (var i = 0; i < rawCats.length; i++) {
      var cid = String(rawCats[i].category_id || '');
      var cname = String(rawCats[i].category_name || '');
      if (cid && cname) categories.push({ id: cid, name: cname });
    }
  }

  var rawItems = await httpGetJson<Array<Record<string, unknown>>>(
    server + '/player_api.php' + creds + '&action=' + itemAction,
    30000
  );

  var moviePrefix =
    server + '/movie/' + encodeURIComponent(source.user) + '/' + encodeURIComponent(source.pass) + '/';

  var items: VodItem[] = [];
  if (Array.isArray(rawItems)) {
    for (var idx = 0; idx < rawItems.length; idx++) {
      var row = rawItems[idx];
      var id = String(series ? row.series_id || '' : row.stream_id || '');
      if (!id) continue;
      var ext = row.container_extension && String(row.container_extension) !== 'null'
        ? String(row.container_extension)
        : 'mp4';
      var relRaw =
        row.releaseDate || row.release_date || row.releasedate || row.year || '';
      var addedRaw = series
        ? String(row.last_modified || row.added || '')
        : String(row.added || row.last_modified || '');
      var itemUrl = series ? id : moviePrefix + id + '.' + ext;
      var relStr = relRaw ? String(relRaw) : '';
      var imdbStr = normalizeImdbId(String(row.imdb_id || row.imdb || row.tmdb || ''));
      if (!series) {
        var yr = extractYearFromString(relStr || String(row.name || ''));
        if (yr || imdbStr) {
          registerVodSubtitleHints(itemUrl, {
            yearHint: yr ? String(yr) : '',
            imdbHint: imdbStr,
            isSeries: false
          });
        }
      }
      items.push({
        id: id,
        name: String(row.name || (series ? 'Unnamed series' : 'Unnamed movie')),
        category: String(row.category_id || ''),
        url: itemUrl,
        logo: String((series ? row.cover : row.stream_icon) || row.movie_image || row.cover || ''),
        extension: ext,
        added: addedRaw,
        releaseDate: relStr,
        rating: normalizeRating10(
          String(row.rating || ''),
          String(row.rating_5based || '')
        ),
        order: row.num ? String(row.num) : String(idx + 1),
        genre: row.genre ? String(row.genre) : '',
        imdbId: imdbStr || undefined
      });
    }
  }

  var catalog: VodCatalog = {
    categories: categories,
    items: items,
    savedAt: Date.now(),
    schemaVersion: VOD_SCHEMA_VERSION
  };
  if (items.length > 0) {
    await storage.setCache(cacheKey, catalog);
  }
  return catalog;
}

export function buildVodSortEntries(
  items: VodItem[],
  catNames: Record<string, string>,
  series: boolean,
  settings: AppSettings
): VodSortEntry[] {
  var curYear = new Date().getFullYear();
  var maxYear = curYear + 2;
  var nowSec = Math.floor(Date.now() / 1000);
  var parsedAdded: number[] = [];
  var maxAdded = nowSec;

  for (var i = 0; i < items.length; i++) {
    var ts = parseUnixSecondsSafe(items[i].added);
    parsedAdded.push(ts);
    if (ts > maxAdded) maxAdded = ts;
  }

  var entries: VodSortEntry[] = [];
  var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    var rawCat = catNames[it.category] || '';
    if (settings.hide_adult_groups && rawCat && isAdultGroup(rawCat)) continue;

    var addedTs = parsedAdded[j];
    var rel = extractReleaseKeyAndYear(it.releaseDate, it.name, maxYear);
    var rating10 = extractFirstDouble(it.rating);
    if (rating10 > 10 && rating10 <= 100) rating10 = rating10 / 10;
    if (rating10 > 10) rating10 = 10;

    var recencyBoost = 0;
    if (rel.releaseYear >= curYear - 1) recencyBoost = 14;
    else if (rel.releaseYear >= curYear - 3) recencyBoost = 10;
    else if (rel.releaseYear >= curYear - 7) recencyBoost = 6;
    else if (rel.releaseYear >= 2000) recencyBoost = 2;

    var addedBoost = 0;
    if (addedTs > 946684800) {
      var ageDays = Math.max(0, Math.floor((maxAdded - addedTs) / 86400));
      if (ageDays <= 45) addedBoost = 5;
      else if (ageDays <= 180) addedBoost = 3;
      else if (ageDays <= 365) addedBoost = 1;
    }

    var popularity = (rating10 > 0 ? rating10 * 10 : -1000) + recencyBoost + addedBoost;
    var orderNum = parseInt(it.order, 10);
    if (isNaN(orderNum) || orderNum <= 0) orderNum = j + 1;
    var numericId = parseInt(it.id, 10);
    if (isNaN(numericId)) numericId = j + 1;

    var catDisplay = rawCat
      ? (settings.strip_group_prefixes ? stripGroupPrefix(rawCat) : rawCat)
      : (it.genre || (it.category ? 'Group ' + it.category : (series ? 'TV Show' : 'Movie')));

    var subParts: string[] = [catDisplay];
    if (rating10 > 0) subParts.push('★ ' + rating10.toFixed(1));
    if (rel.releaseYear > 0 && it.name.indexOf(String(rel.releaseYear)) === -1) {
      subParts.push(String(rel.releaseYear));
    }
    if (addedTs > 946684800) {
      var dt = new Date(addedTs * 1000);
      var lbl = months[dt.getMonth()] + ' ' + dt.getDate();
      if (dt.getFullYear() !== curYear) lbl += ', ' + dt.getFullYear();
      subParts.push('Added ' + lbl);
    }

    entries.push({
      item: it,
      addedTs: addedTs,
      releaseKey: rel.releaseKey,
      releaseYear: rel.releaseYear,
      rating10: rating10,
      popularityScore: popularity,
      providerOrder: orderNum,
      numericId: numericId,
      normKey: channelSortKey(it.name),
      displaySubtitle: subParts.join('  •  ')
    });
  }

  return entries;
}

export function sortVodEntries(list: VodSortEntry[], mode: VodSortMode): void {
  list.sort((a, b) => {
    if (mode === 'latest_releases') {
      if (b.releaseKey !== a.releaseKey) return b.releaseKey - a.releaseKey;
      if (b.addedTs !== a.addedTs) return b.addedTs - a.addedTs;
      if (b.numericId !== a.numericId) return b.numericId - a.numericId;
      return compareNormalizedKeys(a.normKey, b.normKey);
    }
    if (mode === 'recently_added') {
      if (b.addedTs !== a.addedTs) return b.addedTs - a.addedTs;
      if (b.numericId !== a.numericId) return b.numericId - a.numericId;
      if (b.releaseKey !== a.releaseKey) return b.releaseKey - a.releaseKey;
      return compareNormalizedKeys(a.normKey, b.normKey);
    }
    if (mode === 'most_popular') {
      if (b.popularityScore !== a.popularityScore) return b.popularityScore - a.popularityScore;
      if (b.rating10 !== a.rating10) return b.rating10 - a.rating10;
      if (b.releaseKey !== a.releaseKey) return b.releaseKey - a.releaseKey;
      if (b.addedTs !== a.addedTs) return b.addedTs - a.addedTs;
      return a.providerOrder - b.providerOrder;
    }
    if (mode === 'top_rated') {
      if (b.rating10 !== a.rating10) return b.rating10 - a.rating10;
      if (b.releaseKey !== a.releaseKey) return b.releaseKey - a.releaseKey;
      if (b.addedTs !== a.addedTs) return b.addedTs - a.addedTs;
      return compareNormalizedKeys(a.normKey, b.normKey);
    }
    if (mode === 'z_a') {
      return compareNormalizedKeys(b.normKey, a.normKey);
    }
    if (mode === 'provider_order') {
      if (a.providerOrder !== b.providerOrder) return a.providerOrder - b.providerOrder;
      return a.numericId - b.numericId;
    }
    return compareNormalizedKeys(a.normKey, b.normKey);
  });
}

export function hasVodSources(storage: AppStorage): boolean {
  return storage.getEnabledPlaylists().length > 0;
}

async function buildM3uVodCatalog(
  storage: AppStorage,
  series: boolean,
  forceRefresh: boolean
): Promise<VodCatalog> {
  var enabled = storage.getEnabledPlaylists();
  var settings = storage.getSettings();
  var categories: ProviderCategory[] = [];
  var catSeen: Record<string, boolean> = {};
  var items: VodItem[] = [];

  var seriesGroups: Record<
    string,
    {
      id: string;
      name: string;
      categoryId: string;
      logo: string;
      seasons: Record<number, SeriesEpisode[]>;
      order: number;
    }
  > = {};

  var seq = 0;
  for (var pi = 0; pi < enabled.length; pi++) {
    var src = enabled[pi];
    if (src.type !== 'm3u' || !src.m3uUrl) continue;
    var m3uTxt = '';
    try {
      m3uTxt = await fetchM3uRawCached(src, storage, forceRefresh);
    } catch (_e) {
      continue;
    }
    var parsed = parseM3uContent(m3uTxt, src.name || 'Playlist');
    for (var i = 0; i < parsed.entries.length; i++) {
      var ent = parsed.entries[i];
      if (settings.hide_adult_groups && isAdultGroup(ent.group)) continue;
      var grpName = settings.strip_group_prefixes ? stripGroupPrefix(ent.group) : ent.group;
      var catId = 'm3u_' + src.id + ':' + grpName;

      var epMatch = classifyM3uEpisode(ent.name, ent.group, ent.url);
      if (series && epMatch) {
        if (!catSeen[catId]) {
          catSeen[catId] = true;
          categories.push({ id: catId, name: grpName });
        }
        var normKey = normalizeChannelName(epMatch.seriesName) || epMatch.seriesName.toLowerCase();
        var sid = 'm3u_series:' + normKey;
        if (!seriesGroups[sid]) {
          seq++;
          seriesGroups[sid] = {
            id: sid,
            name: epMatch.seriesName,
            categoryId: catId,
            logo: ent.logo || '',
            seasons: {},
            order: seq
          };
        }
        var sg = seriesGroups[sid];
        if (!sg.logo && ent.logo) sg.logo = ent.logo;
        if (!sg.seasons[epMatch.seasonNum]) sg.seasons[epMatch.seasonNum] = [];
        sg.seasons[epMatch.seasonNum].push({
          id: sid + ':s' + epMatch.seasonNum + 'e' + epMatch.episodeNum + '_' + sg.seasons[epMatch.seasonNum].length,
          episodeNum: epMatch.episodeNum,
          seasonKey: String(epMatch.seasonNum),
          title: epMatch.episodeTitle,
          url: ent.url,
          containerExtension: epMatch.ext || 'mp4',
          durationSec: 0,
          plot: grpName,
          thumb: ent.logo || ''
        });
        var m3uShowYr = extractYearFromString(epMatch.seriesName);
        registerVodSubtitleHints(ent.url, {
          yearHint: m3uShowYr ? String(m3uShowYr) : '',
          isSeries: true
        });
      } else if (!series && !epMatch && isM3uMovieEntry(ent.group, ent.url)) {
        if (!catSeen[catId]) {
          catSeen[catId] = true;
          categories.push({ id: catId, name: grpName });
        }
        seq++;
        var mvExtMatch = ent.url.match(/\.([a-z0-9]{2,5})(?:\?.*)?$/i);
        var m3uMovieYr = extractYearFromString(ent.name);
        if (m3uMovieYr) {
          registerVodSubtitleHints(ent.url, { yearHint: String(m3uMovieYr), isSeries: false });
        }
        items.push({
          id: 'm3u_movie:' + seq,
          name: ent.name,
          category: catId,
          url: ent.url,
          logo: ent.logo || '',
          extension: mvExtMatch ? mvExtMatch[1].toLowerCase() : 'mp4',
          added: '',
          releaseDate: '',
          rating: '',
          order: String(seq),
          genre: grpName
        });
      }
    }
  }

  if (series) {
    var keys = Object.keys(seriesGroups);
    for (var ki = 0; ki < keys.length; ki++) {
      var groupObj = seriesGroups[keys[ki]];
      var seasonNums = Object.keys(groupObj.seasons)
        .map((n) => parseInt(n, 10) || 1)
        .sort((a, b) => a - b);
      var builtSeasons: SeriesSeasonData[] = [];
      for (var si = 0; si < seasonNums.length; si++) {
        var sn = seasonNums[si];
        var eps = groupObj.seasons[sn].slice().sort((a, b) => a.episodeNum - b.episodeNum);
        builtSeasons.push({
          seasonKey: String(sn),
          label: 'Season ' + sn,
          episodes: eps
        });
      }
      m3uSeriesDetailMap[groupObj.id] = {
        seriesId: groupObj.id,
        name: groupObj.name,
        cover: groupObj.logo,
        plot: builtSeasons.length + ' Season' + (builtSeasons.length === 1 ? '' : 's') + ' (from playlist)',
        cast: '',
        genre: 'TV Show',
        rating: '',
        seasons: builtSeasons
      };
      items.push({
        id: groupObj.id,
        name: groupObj.name,
        category: groupObj.categoryId,
        url: groupObj.id,
        logo: groupObj.logo,
        extension: 'mp4',
        added: '',
        releaseDate: '',
        rating: '',
        order: String(groupObj.order),
        genre: 'TV Show'
      });
    }
  }

  return {
    categories: categories,
    items: items,
    savedAt: Date.now(),
    schemaVersion: VOD_SCHEMA_VERSION
  };
}

function registerVodCatalogHints(items: VodItem[], series: boolean): void {
  if (series) return;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it.url) continue;
    var yr = extractYearFromString(it.releaseDate || it.name);
    if (yr || it.imdbId) {
      registerVodSubtitleHints(it.url, {
        yearHint: yr ? String(yr) : '',
        imdbHint: it.imdbId || '',
        isSeries: false
      });
    }
  }
}

export async function fetchCombinedVodCatalog(
  storage: AppStorage,
  series: boolean,
  forceRefresh: boolean
): Promise<VodCatalog> {
  var primary = storage.getPrimaryXtreamSource();
  var xtreamCat: VodCatalog | null = null;
  if (primary) {
    xtreamCat = await fetchXtreamVodCatalog(primary, series, storage, forceRefresh);
  }
  var m3uCat = await buildM3uVodCatalog(storage, series, forceRefresh);

  if (xtreamCat && m3uCat.items.length === 0) {
    registerVodCatalogHints(xtreamCat.items, series);
    return xtreamCat;
  }
  if (!xtreamCat) {
    registerVodCatalogHints(m3uCat.items, series);
    return m3uCat;
  }

  var cats = xtreamCat.categories.concat(m3uCat.categories);
  var combined = xtreamCat.items.concat(m3uCat.items);
  registerVodCatalogHints(combined, series);
  return {
    categories: cats,
    items: combined,
    savedAt: Math.max(xtreamCat.savedAt, m3uCat.savedAt),
    schemaVersion: VOD_SCHEMA_VERSION
  };
}

export async function fetchSeriesDetail(
  source: PlaylistSource | null,
  seriesId: string,
  fallbackName: string,
  storage?: AppStorage
): Promise<SeriesDetail> {
  if (seriesId.indexOf('m3u_series:') === 0) {
    if (!m3uSeriesDetailMap[seriesId] && storage) {
      await buildM3uVodCatalog(storage, true, false);
    }
    var m3uFound = m3uSeriesDetailMap[seriesId];
    if (m3uFound) return m3uFound;
    throw new Error('Could not find playlist episodes for "' + fallbackName + '".');
  }

  if (!source || !source.server) {
    throw new Error('Connect an Xtream Codes account in Sources to load series episodes.');
  }

  var cacheKey = source.id + ':' + seriesId;
  var cachedDetail = xtreamSeriesDetailCache[cacheKey];
  if (cachedDetail && Date.now() - cachedDetail.savedAt < SERIES_DETAIL_TTL_MS) {
    return cachedDetail.detail;
  }

  var server = normalizeServerUrl(source.server);
  var creds = buildCredentialsQuery(source.user, source.pass);
  var raw = await httpGetJson<{
    info?: Record<string, unknown>;
    seasons?: Array<{ season_number?: string | number; name?: string }>;
    episodes?: Record<string, Array<Record<string, unknown>>> | Array<Record<string, unknown>>;
  }>(server + '/player_api.php' + creds + '&action=get_series_info&series_id=' + encodeURIComponent(seriesId), 20000);

  var info = raw && raw.info ? raw.info : {};
  var seriesImdbHint = normalizeImdbId(String(info.imdb_id || info.imdb || ''));
  var seriesYr = extractYearFromString(String(info.releaseDate || info.release_date || info.name || fallbackName));
  var seriesYrHint = seriesYr ? String(seriesYr) : '';
  var seasonNameMap: Record<string, string> = {};
  if (raw && Array.isArray(raw.seasons)) {
    for (var s = 0; s < raw.seasons.length; s++) {
      var sn = String(raw.seasons[s].season_number || '');
      if (sn && raw.seasons[s].name) seasonNameMap[sn] = String(raw.seasons[s].name);
    }
  }

  var groupedRaw: Record<string, Array<Record<string, unknown>>> = {};
  if (raw && Array.isArray(raw.episodes)) {
    for (var ai = 0; ai < raw.episodes.length; ai++) {
      var itemObj = raw.episodes[ai];
      if (Array.isArray(itemObj)) {
        groupedRaw[String(ai + 1)] = itemObj as unknown as Array<Record<string, unknown>>;
      } else if (itemObj && typeof itemObj === 'object') {
        var sKey = String(itemObj.season || itemObj.season_number || '1');
        if (!groupedRaw[sKey]) groupedRaw[sKey] = [];
        groupedRaw[sKey].push(itemObj);
      }
    }
  } else if (raw && raw.episodes && typeof raw.episodes === 'object') {
    groupedRaw = raw.episodes as Record<string, Array<Record<string, unknown>>>;
  }

  var seasons: SeriesSeasonData[] = [];
  var keys = Object.keys(groupedRaw).sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0));

  for (var ki = 0; ki < keys.length; ki++) {
    var sk = keys[ki];
    var list = Array.isArray(groupedRaw[sk]) ? groupedRaw[sk] : [];
    var eps: SeriesEpisode[] = [];
    for (var ei = 0; ei < list.length; ei++) {
      var er = list[ei];
      if (!er || typeof er !== 'object') continue;
      var eid = String(er.id || '');
      var directUrl = er.direct_source && /^https?:\/\//i.test(String(er.direct_source)) ? String(er.direct_source) : '';
      if (!eid && !directUrl) continue;
      var extRaw =
        er.container_extension && String(er.container_extension) !== 'null'
          ? String(er.container_extension).replace(/^\./, '').trim()
          : '';
      var ext = extRaw || 'mp4';
      var epInfo = er.info && typeof er.info === 'object' ? (er.info as Record<string, unknown>) : {};
      var epNumVal = parseInt(String(er.episode_num || ei + 1), 10) || ei + 1;
      var epUrl = eid
        ? server +
          '/series/' +
          encodeURIComponent(source.user) +
          '/' +
          encodeURIComponent(source.pass) +
          '/' +
          eid +
          '.' +
          ext
        : directUrl;
      registerVodSubtitleHints(epUrl, {
        yearHint: seriesYrHint,
        imdbHint: seriesImdbHint,
        isSeries: true
      });
      eps.push({
        id: eid || 'direct_' + ei,
        episodeNum: epNumVal,
        seasonKey: sk,
        title: String(er.title || er.name || 'Episode ' + epNumVal),
        url: epUrl,
        containerExtension: ext,
        durationSec: parseInt(String(epInfo.duration_secs || 0), 10) || 0,
        plot: String(epInfo.plot || ''),
        thumb: String(epInfo.movie_image || '')
      });
    }
    if (eps.length > 0) {
      eps.sort((a, b) => a.episodeNum - b.episodeNum);
      seasons.push({
        seasonKey: sk,
        label: seasonNameMap[sk] || 'Season ' + sk,
        episodes: eps
      });
    }
  }

  var detail: SeriesDetail = {
    seriesId: seriesId,
    name: String(info.name || fallbackName),
    cover: String(info.cover || ''),
    plot: String(info.plot || ''),
    cast: String(info.cast || ''),
    genre: String(info.genre || ''),
    rating: normalizeRating10(String(info.rating || ''), String(info.rating_5based || '')),
    seasons: seasons
  };
  if (seasons.length > 0) {
    xtreamSeriesDetailCache[cacheKey] = { detail: detail, savedAt: Date.now() };
  }
  return detail;
}

function formatClockTime(dateObj: Date): string {
  var h = dateObj.getHours();
  var m = dateObj.getMinutes();
  var hh = h < 10 ? '0' + h : String(h);
  var mm = m < 10 ? '0' + m : String(m);
  return hh + ':' + mm;
}

function parseEpgTimeDisplay(item: Record<string, unknown>, strKey: string, tsKey: string): string {
  var ts = parseUnixSecondsSafe(String(item[tsKey] || ''));
  if (ts > 0) {
    return formatClockTime(new Date(ts * 1000));
  }
  var raw = String(item[strKey] || '');
  var tm = raw.match(/\b(\d{2}:\d{2})/);
  return tm ? tm[1] : raw;
}

export async function fetchShortEpgPair(
  serverRaw: string,
  user: string,
  pass: string,
  streamId: string
): Promise<EpgPair> {
  var server = normalizeServerUrl(serverRaw);
  if (!server || !user || !pass || !streamId) {
    return { now: 'No information', next: '', nowTime: '', fetchedAt: Date.now() };
  }
  var creds = buildCredentialsQuery(user, pass);
  var url =
    server +
    '/player_api.php' +
    creds +
    '&action=get_short_epg&stream_id=' +
    encodeURIComponent(streamId) +
    '&limit=2';

  var resp = await httpGetJson<{
    epg_list?: Array<Record<string, unknown>>;
    epg?: Array<Record<string, unknown>>;
    epg_listings?: Array<Record<string, unknown>>;
  }>(url, 8000);

  var list = resp.epg_list || resp.epg || resp.epg_listings || [];
  var nowTitle = 'No information';
  var nextTitle = '';
  var nowTime = '';

  if (Array.isArray(list) && list.length > 0) {
    var cur = list[0];
    if (cur) {
      nowTitle = decodeEpgText(String(cur.title || 'No information')) || 'No information';
      var s = parseEpgTimeDisplay(cur, 'start', 'start_timestamp');
      var e = parseEpgTimeDisplay(cur, 'end', 'stop_timestamp');
      if (s || e) nowTime = s + (s && e ? ' - ' : '') + e;
    }
    if (list.length > 1 && list[1]) {
      nextTitle = decodeEpgText(String(list[1].title || ''));
    }
  }

  return { now: nowTitle, next: nextTitle, nowTime: nowTime, fetchedAt: Date.now() };
}

function formatTimeshiftStamp(epochSec: number): string {
  var d = new Date(epochSec * 1000);
  var pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ':' +
    pad(d.getHours()) +
    '-' +
    pad(d.getMinutes())
  );
}

export async function fetchProgrammeDetails(
  serverRaw: string,
  user: string,
  pass: string,
  streamId: string,
  tryArchive: boolean
): Promise<{
  programmes: EpgProgramme[];
  catchups: Array<{ label: string; title: string; url: string }>;
}> {
  var server = normalizeServerUrl(serverRaw);
  var creds = buildCredentialsQuery(user, pass);
  var dataUrl =
    server +
    '/player_api.php' +
    creds +
    '&action=get_simple_data_table&stream_id=' +
    encodeURIComponent(streamId);

  var resp = await httpGetJson<{
    epg_listings?: Array<Record<string, unknown>>;
    epg_list?: Array<Record<string, unknown>>;
    epg?: Array<Record<string, unknown>>;
  }>(dataUrl, 12000).catch(() => null);

  var rawList = resp ? resp.epg_listings || resp.epg_list || resp.epg || [] : [];
  if (!Array.isArray(rawList) || rawList.length === 0) {
    var fallback = await httpGetJson<{
      epg_listings?: Array<Record<string, unknown>>;
      epg_list?: Array<Record<string, unknown>>;
      epg?: Array<Record<string, unknown>>;
    }>(
      server +
        '/player_api.php' +
        creds +
        '&action=get_short_epg&stream_id=' +
        encodeURIComponent(streamId) +
        '&limit=8',
      10000
    ).catch(() => null);
    rawList = fallback ? fallback.epg_listings || fallback.epg_list || fallback.epg || [] : [];
  }

  var nowSec = Math.floor(Date.now() / 1000);
  var programmes: EpgProgramme[] = [];
  var catchups: Array<{ label: string; title: string; url: string }> = [];

  for (var i = 0; i < rawList.length; i++) {
    var row = rawList[i];
    if (!row) continue;
    var title = decodeEpgText(String(row.title || 'Untitled programme')) || 'Untitled programme';
    var desc =
      decodeEpgText(String(row.description || '')) ||
      decodeEpgText(String(row.desc || '')) ||
      'No description supplied.';
    var startTs = parseUnixSecondsSafe(String(row.start_timestamp || ''));
    var stopTs = parseUnixSecondsSafe(String(row.stop_timestamp || ''));
    var startStr = parseEpgTimeDisplay(row, 'start', 'start_timestamp');
    var endStr = parseEpgTimeDisplay(row, 'end', 'stop_timestamp');
    var hasArchive =
      Number(row.has_archive || 0) === 1 ||
      (tryArchive && startTs > 0 && stopTs > startTs && stopTs < nowSec);
    var nowPlaying = Number(row.now_playing || 0) === 1 || (startTs > 0 && stopTs > 0 && nowSec >= startTs && nowSec < stopTs);

    programmes.push({
      title: title,
      description: desc,
      startStr: startStr,
      endStr: endStr,
      startDateTime: String(row.start || ''),
      startEpochSec: startTs,
      endEpochSec: stopTs,
      hasArchive: hasArchive,
      nowPlaying: nowPlaying
    });

    if (hasArchive && startTs > 0 && stopTs > startTs && startTs < nowSec && catchups.length < 25) {
      var durMin = Math.max(5, Math.ceil((stopTs - startTs) / 60));
      var tsUrl =
        server +
        '/timeshift/' +
        encodeURIComponent(user) +
        '/' +
        encodeURIComponent(pass) +
        '/' +
        durMin +
        '/' +
        formatTimeshiftStamp(startTs) +
        '/' +
        streamId +
        '.ts';
      catchups.push({
        label: (startStr || formatTimeshiftStamp(startTs)) + ' • ' + title,
        title: title,
        url: tsUrl
      });
    }
  }

  return { programmes: programmes, catchups: catchups };
}
