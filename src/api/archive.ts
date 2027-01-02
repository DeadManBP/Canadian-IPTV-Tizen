import { AppStorage } from '../store/storage';
import { compareNormalizedKeys } from '../store/helpers';
import { httpGetJson } from './http';

export type ArchiveSortMode = 'popular' | 'top_rated' | 'newest' | 'oldest' | 'az';

export interface ArchiveCollectionSpec {
  id: string;
  label: string;
  query: string;
}

export interface ArchiveVodItem {
  identifier: string;
  title: string;
  year: string;
  description: string;
  creator: string;
  downloads: number;
  avgRating: number;
  collectionLabel: string;
  posterUrl: string;
}

export interface ArchiveSearchResult {
  items: ArchiveVodItem[];
  numFound: number;
  start: number;
}

export interface ArchivePlayableFile {
  name: string;
  label: string;
  url: string;
  sizeBytes: number;
  durationSec: number;
  format: string;
}

export interface ArchiveItemMetadata {
  identifier: string;
  title: string;
  year: string;
  description: string;
  posterUrl: string;
  files: ArchivePlayableFile[];
}

export const ARCHIVE_SORT_OPTIONS: Array<{ key: ArchiveSortMode; label: string; apiSort: string }> = [
  { key: 'popular', label: 'Most Downloaded', apiSort: 'downloads desc' },
  { key: 'top_rated', label: 'Top Rated (★)', apiSort: 'avg_rating desc' },
  { key: 'newest', label: 'Year (Newest)', apiSort: 'year desc' },
  { key: 'oldest', label: 'Year (Oldest)', apiSort: 'year asc' },
  { key: 'az', label: 'Title (A–Z)', apiSort: 'titleSorter asc' }
];

export const ARCHIVE_COLLECTIONS: ArchiveCollectionSpec[] = [
  {
    id: 'all',
    label: '🎬  All Classics (Featured)',
    query:
      '(collection:feature_films OR collection:SciFi_Horror OR collection:Film_Noir OR collection:Comedy_Films OR collection:silent_films OR collection:classic_tv)'
  },
  { id: 'feature_films', label: '🎞  Feature Films', query: 'collection:feature_films' },
  { id: 'SciFi_Horror', label: '👽  Sci-Fi & Horror', query: 'collection:SciFi_Horror' },
  { id: 'Film_Noir', label: '🕶  Film Noir', query: 'collection:Film_Noir' },
  { id: 'Comedy_Films', label: '😂  Comedy Classics', query: 'collection:Comedy_Films' },
  { id: 'silent_films', label: '🎹  Silent Cinema', query: 'collection:silent_films' },
  {
    id: 'cartoons',
    label: '📺  Classic Cartoons',
    query: '(collection:classic_cartoons OR collection:more_animation)'
  },
  { id: 'classic_tv', label: '📡  Vintage TV & Serials', query: 'collection:classic_tv' },
  {
    id: 'classic_sitcoms',
    label: '🎭  Classic Sitcoms',
    query:
      '(collection:classic_tv AND (licenseurl:*publicdomain* OR licenseurl:*zero*) AND (subject:sitcom OR subject:"situation comedy" OR title:("Beverly Hillbillies" OR "The Lucy Show" OR "Lucy" OR "Andy Griffith" OR "Ozzie" OR "Burns and Allen" OR "Jack Benny" OR "Dick Van Dyke" OR "Petticoat Junction" OR "My Little Margie" OR "Life with Elizabeth" OR "Date with the Angels" OR "Abbott and Costello" OR "I Married Joan" OR "Steptoe" OR "Topper" OR "Beulah" OR "Dusty\'s Trail" OR "Make Room for Daddy" OR "McHale" OR "Green Acres" OR "Dennis the Menace" OR "Mister Ed" OR "Bachelor Father" OR "Our Miss Brooks")) AND NOT year:[1978 TO 2030] AND NOT title:promo)'
  },
  {
    id: 'pd_wrestling',
    label: '🏆  PD & Indie Wrestling',
    query:
      '(identifier:(GMoWV2-Digiview-PDDisc OR sportsbeamswrestlingthrills OR 88064-wrestling-vwr OR "the-fat-and-lean-wrestling-match-1900-nouvelles-luttes-extravagantes-directed-by-georges-melies" OR "the-wrestler-1974" OR RacketGirls1951 OR TheManlyArts OR 621211TheJackBennyProgramS13e11JackRefereesAWrestlingMatch OR 6msIyPuUrODjuTSo6hNPFylXQkli5v OR yaIkY59TRTpSBnQfg7al9vpIlG1iMg OR "doctor-of-doom-1963-full-movie" OR "el-santo-vs-la-invasion-de-los-marcianos-1967-pelicula-completa") OR (collection:community_media AND (title:"Powerhouse Wrestling" OR title:"Championship Wrestling" OR title:"New World Wrestling" OR title:"Wrestling From Japan" OR subject:"pro wrestling" OR subject:"professional wrestling") AND (licenseurl:*creativecommons* OR licenseurl:*publicdomain* OR licenseurl:*zero*)))'
  },
  { id: 'prelinger', label: '📽  Documentaries & Retro', query: 'collection:prelinger' }
];

const ARCHIVE_CACHE_PREFIX = 'archive_vod_v1_';
const ARCHIVE_CACHE_TTL_MS = 4 * 3600 * 1000;
const ARCHIVE_META_TTL_MS = 30 * 60 * 1000;
const META_MEMORY_CACHE: Record<string, { savedAt: number; data: ArchiveItemMetadata }> = {};
const SEARCH_MEMORY_CACHE: Record<string, { savedAt: number; data: ArchiveSearchResult }> = {};

export function clearArchiveMemoryCaches(): void {
  var mKeys = Object.keys(META_MEMORY_CACHE);
  for (var i = 0; i < mKeys.length; i++) delete META_MEMORY_CACHE[mKeys[i]];
  var sKeys = Object.keys(SEARCH_MEMORY_CACHE);
  for (var j = 0; j < sKeys.length; j++) delete SEARCH_MEMORY_CACHE[sKeys[j]];
}

export function archivePosterUrl(identifier: string): string {
  return 'https://archive.org/services/img/' + encodeURIComponent(identifier);
}

export function isArchiveMyListUrl(url: string, sourceLabel?: string): boolean {
  var u = (url || '').toLowerCase();
  var s = (sourceLabel || '').toLowerCase();
  return (
    u.indexOf('archive_item:') === 0 ||
    u.indexOf('archive.org/download/') !== -1 ||
    s.indexOf('free vod') !== -1 ||
    s.indexOf('archive') !== -1
  );
}

function firstString(val: unknown): string {
  if (Array.isArray(val)) return val.length > 0 && val[0] != null ? String(val[0]) : '';
  return val != null ? String(val) : '';
}

function stripHtml(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseYear(rawYear: string, rawDate: string): string {
  var src = (rawYear || '') + ' ' + (rawDate || '');
  var m = /\b(18\d\d|19\d\d|20\d\d)\b/.exec(src);
  return m ? m[1] : '';
}

function collectionPrettyLabel(rawCollection: unknown, fallbackLabel: string, selectedColId?: string): string {
  if (selectedColId === 'classic_sitcoms' || selectedColId === 'pd_wrestling') {
    return fallbackLabel;
  }
  var list: string[] = Array.isArray(rawCollection)
    ? rawCollection.map((x) => String(x || ''))
    : rawCollection != null
    ? [String(rawCollection)]
    : [];
  for (var i = 0; i < ARCHIVE_COLLECTIONS.length; i++) {
    var col = ARCHIVE_COLLECTIONS[i];
    if (col.id === 'all' || col.id === 'classic_sitcoms' || col.id === 'pd_wrestling') continue;
    for (var j = 0; j < list.length; j++) {
      var low = list[j].toLowerCase();
      if (
        low === col.id.toLowerCase() ||
        (col.id === 'cartoons' && (low === 'classic_cartoons' || low === 'more_animation'))
      ) {
        return col.label.replace(/^[^\w]+/, '').trim();
      }
    }
  }
  return fallbackLabel;
}

function buildArchiveQuery(collectionId: string, searchQuery: string): { query: string; colLabel: string } {
  var spec = ARCHIVE_COLLECTIONS[0];
  for (var i = 0; i < ARCHIVE_COLLECTIONS.length; i++) {
    if (ARCHIVE_COLLECTIONS[i].id === collectionId) {
      spec = ARCHIVE_COLLECTIONS[i];
      break;
    }
  }
  var cleanQ = (searchQuery || '').replace(/[^\w\s\-'"']/g, ' ').replace(/\s+/g, ' ').trim();
  var q = spec.query + ' AND mediatype:movies AND NOT collection:test_collection';
  if (cleanQ) {
    var safePhrase = cleanQ.replace(/"/g, '');
    q += ' AND (title:("' + safePhrase + '") OR subject:("' + safePhrase + '") OR description:("' + safePhrase + '"))';
  }
  return {
    query: q,
    colLabel: spec.label.replace(/^[^\w]+/, '').trim()
  };
}

export async function searchArchiveVod(
  storage: AppStorage,
  collectionId: string,
  sortMode: ArchiveSortMode,
  searchQuery: string,
  start: number,
  rows: number,
  forceRefresh?: boolean
): Promise<ArchiveSearchResult> {
  var cleanQ = (searchQuery || '').trim();
  var cacheKey = collectionId + '|' + sortMode + '|' + cleanQ.toLowerCase() + '|' + start + '|' + rows;
  if (!forceRefresh && SEARCH_MEMORY_CACHE[cacheKey]) {
    if (Date.now() - SEARCH_MEMORY_CACHE[cacheKey].savedAt < ARCHIVE_CACHE_TTL_MS) {
      return SEARCH_MEMORY_CACHE[cacheKey].data;
    }
  }
  var diskKey = ARCHIVE_CACHE_PREFIX + collectionId + '_' + sortMode + '_' + start;
  if (!forceRefresh && !cleanQ && start === 0) {
    var diskCached = await storage.getCache<{ savedAt: number; data: ArchiveSearchResult }>(diskKey);
    if (diskCached && Date.now() - diskCached.savedAt < ARCHIVE_CACHE_TTL_MS && diskCached.data) {
      SEARCH_MEMORY_CACHE[cacheKey] = diskCached;
      return diskCached.data;
    }
  }

  var sortSpec = 'downloads desc';
  for (var si = 0; si < ARCHIVE_SORT_OPTIONS.length; si++) {
    if (ARCHIVE_SORT_OPTIONS[si].key === sortMode) {
      sortSpec = ARCHIVE_SORT_OPTIONS[si].apiSort;
      break;
    }
  }

  var pageNum = Math.floor(start / Math.max(1, rows)) + 1;
  var qInfo = buildArchiveQuery(collectionId, cleanQ);
  var url =
    'https://archive.org/advancedsearch.php?q=' +
    encodeURIComponent(qInfo.query) +
    '&fl[]=identifier&fl[]=title&fl[]=year&fl[]=date&fl[]=description&fl[]=creator&fl[]=downloads&fl[]=avg_rating&fl[]=collection' +
    '&sort[]=' +
    encodeURIComponent(sortSpec) +
    '&rows=' +
    rows +
    '&page=' +
    pageNum +
    '&output=json';

  var json = await httpGetJson<any>(url, 18000);
  var resp = json && json.response ? json.response : {};
  var numFound = parseInt(String(resp.numFound || '0'), 10) || 0;
  var docs: any[] = Array.isArray(resp.docs) ? resp.docs : [];
  var items: ArchiveVodItem[] = [];
  for (var i = 0; i < docs.length; i++) {
    var d = docs[i] || {};
    var id = firstString(d.identifier).trim();
    if (!id) continue;
    var title = stripHtml(firstString(d.title)) || id;
    var yr = parseYear(firstString(d.year), firstString(d.date));
    var desc = stripHtml(firstString(d.description));
    var creator = stripHtml(firstString(d.creator));
    var downloads = parseInt(String(d.downloads || '0'), 10) || 0;
    var avgRating = parseFloat(String(d.avg_rating || '0')) || 0;
    items.push({
      identifier: id,
      title: title,
      year: yr,
      description: desc,
      creator: creator,
      downloads: downloads,
      avgRating: avgRating,
      collectionLabel: collectionPrettyLabel(d.collection, qInfo.colLabel, collectionId),
      posterUrl: archivePosterUrl(id)
    });
  }

  var result: ArchiveSearchResult = {
    items: items,
    numFound: numFound,
    start: start
  };
  var payload = { savedAt: Date.now(), data: result };
  SEARCH_MEMORY_CACHE[cacheKey] = payload;
  if (!cleanQ && start === 0) {
    storage.setCache(diskKey, payload).catch(() => {});
  }
  return result;
}

function encodeArchivePath(fileName: string): string {
  var parts = fileName.split('/');
  var out: string[] = [];
  for (var i = 0; i < parts.length; i++) {
    out.push(encodeURIComponent(parts[i]));
  }
  return out.join('/');
}

function formatDurationSec(sec: number): string {
  if (!sec || sec <= 0) return '';
  var s = Math.floor(sec);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var rem = s % 60;
  if (h > 0) return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
  return m + ':' + (rem < 10 ? '0' : '') + rem;
}

export function formatArchiveSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) {
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }
  return Math.max(1, Math.round(bytes / (1024 * 1024))) + ' MB';
}

function fileQualityRank(formatLow: string, fileNameLow: string): number {
  if (formatLow === 'h.264') return 4;
  if (formatLow === 'mpeg4') return 3;
  if (formatLow === 'h.264 ia') return 2;
  if (formatLow === '512kb mpeg4' || fileNameLow.indexOf('_512kb.mp4') !== -1) return 1;
  return 0;
}

export async function fetchArchiveItemMetadata(identifier: string): Promise<ArchiveItemMetadata> {
  var cleanId = (identifier || '').replace(/^archive_item:/i, '').trim();
  if (!cleanId) throw new Error('Missing Archive.org item identifier');

  if (META_MEMORY_CACHE[cleanId]) {
    if (Date.now() - META_MEMORY_CACHE[cleanId].savedAt < ARCHIVE_META_TTL_MS) {
      return META_MEMORY_CACHE[cleanId].data;
    }
  }

  var url = 'https://archive.org/metadata/' + encodeURIComponent(cleanId);
  var data = await httpGetJson<any>(url, 15000);
  if (!data || typeof data !== 'object' || !data.metadata) {
    throw new Error('Archive.org item metadata unavailable or removed.');
  }
  var meta = data.metadata || {};
  if (String(meta['access-restricted-item'] || '').toLowerCase() === 'true') {
    throw new Error('This Archive.org item requires borrowing and is not direct-streamable.');
  }

  var title = stripHtml(firstString(meta.title)) || cleanId;
  var year = parseYear(firstString(meta.year), firstString(meta.date));
  var description = stripHtml(firstString(meta.description));
  var server = firstString(data.server).trim();
  var dir = firstString(data.dir).trim();
  var rawFiles: any[] = Array.isArray(data.files) ? data.files : [];

  var bestByStem: Record<string, { file: ArchivePlayableFile; rank: number }> = {};
  for (var i = 0; i < rawFiles.length; i++) {
    var f = rawFiles[i] || {};
    var name = firstString(f.name).trim();
    if (!name) continue;
    var nameLow = name.toLowerCase();
    if (nameLow.indexOf('.mp4') !== nameLow.length - 4) continue;
    if (nameLow.indexOf('__ia_thumb') !== -1 || nameLow.indexOf('.thumbs/') !== -1) continue;

    var format = firstString(f.format).trim();
    var formatLow = format.toLowerCase();
    var rank = fileQualityRank(formatLow, nameLow);
    if (rank <= 0) continue;

    var sizeBytes = parseInt(String(f.size || '0'), 10) || 0;
    if (sizeBytes <= 0) continue;

    var durationSec = Math.round(parseFloat(String(f.length || '0')) || 0);
    var stem = nameLow.replace(/_512kb\.mp4$/i, '').replace(/\.mp4$/i, '');
    var rawLabel = stripHtml(firstString(f.title));
    if (!rawLabel) {
      var slashIdx = name.lastIndexOf('/');
      var baseName = slashIdx >= 0 ? name.substring(slashIdx + 1) : name;
      rawLabel = baseName
        .replace(/_512kb\.mp4$/i, '')
        .replace(/\.mp4$/i, '')
        .replace(/[_]+/g, ' ')
        .trim();
    }

    var streamUrl =
      server && dir
        ? 'https://' + server + dir + '/' + encodeArchivePath(name)
        : 'https://archive.org/download/' + encodeURIComponent(cleanId) + '/' + encodeArchivePath(name);

    var entry: ArchivePlayableFile = {
      name: name,
      label: rawLabel || title,
      url: streamUrl,
      sizeBytes: sizeBytes,
      durationSec: durationSec,
      format: format || 'MP4'
    };
    var prev = bestByStem[stem];
    if (!prev || rank > prev.rank || (rank === prev.rank && sizeBytes > prev.file.sizeBytes)) {
      bestByStem[stem] = { file: entry, rank: rank };
    }
  }

  var files: ArchivePlayableFile[] = [];
  var stems = Object.keys(bestByStem);
  for (var si = 0; si < stems.length; si++) {
    files.push(bestByStem[stems[si]].file);
  }
  // Drop tiny sub-256KB bumper clips if real feature files exist
  var substantial = files.filter((x) => x.sizeBytes >= 256 * 1024);
  if (substantial.length > 0) files = substantial;

  files.sort((a, b) => compareNormalizedKeys(a.name, b.name));

  var result: ArchiveItemMetadata = {
    identifier: cleanId,
    title: title,
    year: year,
    description: description,
    posterUrl: archivePosterUrl(cleanId),
    files: files
  };
  META_MEMORY_CACHE[cleanId] = { savedAt: Date.now(), data: result };
  return result;
}

export function formatArchiveFileMeta(file: ArchivePlayableFile): string {
  var parts: string[] = [];
  var dur = formatDurationSec(file.durationSec);
  if (dur) parts.push(dur);
  var sz = formatArchiveSize(file.sizeBytes);
  if (sz) parts.push(sz);
  if (file.format) parts.push(file.format);
  return parts.join(' • ');
}
