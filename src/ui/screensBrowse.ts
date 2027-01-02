import { ArchiveVodItem, isArchiveMyListUrl, searchArchiveVod } from '../api/archive';
import { probeStreamHealth } from '../api/http';
import { loadFreeTvCatalog } from '../api/m3u';
import {
  buildVodSortEntries,
  fetchCombinedVodCatalog,
  fetchProgrammeDetails,
  fetchProviderLiveCatalog,
  fetchSeriesDetail,
  fetchShortEpgPair,
  hasVodSources,
  sortVodEntries
} from '../api/xtream';
import { openArchiveItemAndPlay } from './screensFreeVod';
import { DEMO_CHANNELS, VOD_SORT_OPTIONS } from '../store/constants';
import {
  channelInitials,
  channelSortKey,
  compareNormalizedKeys,
  escapeHtml,
  formatDurationMs,
  vodSortLabel
} from '../store/helpers';
import { AppStorage } from '../store/storage';
import {
  ChannelItem,
  EpgPair,
  FreeTvCatalog,
  NavSection,
  PlayerBackTarget,
  PlayerSession,
  ProviderCategory,
  ProviderLiveCatalog,
  ReleaseUpdateInfo,
  SeriesDetail,
  SeriesQueueEntry,
  StreamVersionOption,
  VodCatalog,
  VodSortMode
} from '../types';
import { showConfirm, showFreeStreamsNoticeDialog, showMenu, showMessage, showResumeDialog, showToast } from './dialogs';
import { attachLongPressOk, focusElement, isLeftKey, isRightKey, moveSpatialFocus, TV_KEYS } from './remote';
import { VirtualList } from './virtualList';

var savedSearchQuery = '';
var savedSearchScope = 'ALL';
var savedSearchFocusKey = '';
var savedExpandedGroups: Record<string, boolean> = {};

export function clearSavedSearchState(): void {
  savedSearchQuery = '';
  savedSearchScope = 'ALL';
  savedSearchFocusKey = '';
  savedExpandedGroups = {};
}

export interface BrowseHost {
  storage: AppStorage;
  contentEl: HTMLElement;
  focusNavRail: () => void;
  navigate: (section: PlayerBackTarget, opts?: { forceRefresh?: boolean }) => void;
  playSession: (session: PlayerSession) => void;
  getVersions: (name: string, url: string) => StreamVersionOption[];
  epgCache: Record<string, EpgPair>;
  streamHealth: Record<string, number>;
  liveCatalog: ProviderLiveCatalog | null;
  setLiveCatalog: (cat: ProviderLiveCatalog) => void;
  freeCatalog: FreeTvCatalog | null;
  setFreeCatalog: (cat: FreeTvCatalog) => void;
  pendingUpdate: ReleaseUpdateInfo | null;
  sleepLabel: string;
  lastPlayingUrl: string;
  lastPlayingName: string;
}

function makeLogoElement(name: string, logoUrl: string, small?: boolean): HTMLElement {
  var box = document.createElement('div');
  box.className = 'ch-logo-box' + (small ? ' sm' : '');
  box.textContent = channelInitials(name);
  if (logoUrl && /^https?:\/\//i.test(logoUrl)) {
    var img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.src = logoUrl;
    img.onerror = () => {
      if (img.parentNode) img.parentNode.removeChild(img);
    };
    img.onload = () => {
      box.textContent = '';
      box.appendChild(img);
    };
  }
  return box;
}

function formatShortNowClock(): string {
  var d = new Date();
  var h = d.getHours();
  var m = d.getMinutes();
  var ampm = h >= 12 ? 'PM' : 'AM';
  var h12 = h % 12 || 12;
  var mm = m < 10 ? '0' + m : String(m);
  return h12 + ':' + mm + ' ' + ampm;
}

function wireBannerButtons(
  bannerContainer: HTMLElement,
  onLeftEdge: () => void,
  onBottomExit: () => void
): void {
  var rows = bannerContainer.querySelectorAll('.guide-btn-row');
  var grid: HTMLElement[][] = [];
  for (var r = 0; r < rows.length; r++) {
    var cols = rows[r].querySelectorAll('button');
    var rowBtns: HTMLElement[] = [];
    for (var c = 0; c < cols.length; c++) rowBtns.push(cols[c] as HTMLElement);
    if (rowBtns.length > 0) grid.push(rowBtns);
  }
  for (var ri = 0; ri < grid.length; ri++) {
    for (var ci = 0; ci < grid[ri].length; ci++) {
      ((rIdx: number, cIdx: number, btn: HTMLElement) => {
        btn.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
            if (cIdx > 0) focusElement(grid[rIdx][cIdx - 1]);
            else onLeftEdge();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            if (cIdx < grid[rIdx].length - 1) focusElement(grid[rIdx][cIdx + 1]);
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (rIdx > 0) {
              var upCol = Math.min(cIdx, grid[rIdx - 1].length - 1);
              focusElement(grid[rIdx - 1][upCol]);
            }
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (rIdx < grid.length - 1) {
              var dnCol = Math.min(cIdx, grid[rIdx + 1].length - 1);
              focusElement(grid[rIdx + 1][dnCol]);
            } else {
              onBottomExit();
            }
          }
        });
      })(ri, ci, grid[ri][ci]);
    }
  }
}

export function renderHomeScreen(host: BrowseHost): void {
  var settings = host.storage.getSettings();
  var playlists = host.storage.getPlaylists();
  var enabledCount = playlists.filter((p) => p.enabled).length;
  var favs = host.storage.getFavourites();
  var resumeCount = host.storage.getResumeCount();
  var wrap = document.createElement('div');
  wrap.className = 'page-scroll';

  var header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML =
    '<div>' +
    '<div class="page-section-tag">SAMSUNG TIZEN TV</div>' +
    '<div class="page-heading">Welcome to Canadian IPTV</div>' +
    '<div class="page-subtitle">D-pad TV navigation • Hold OK or Info for channel options • Version ' +
    escapeHtml(__APP_VERSION__) +
    '</div>' +
    '</div>';

  if (host.pendingUpdate) {
    var updBtn = document.createElement('button');
    updBtn.type = 'button';
    updBtn.className = 'tv-btn primary';
    updBtn.textContent = '★ Update Available: v' + host.pendingUpdate.version;
    updBtn.addEventListener('click', () => {
      var upd = host.pendingUpdate!;
      showMessage(
        '★',
        'App Update Available (v' + upd.version + ')',
        'A newer Canadian IPTV Tizen package is on GitHub:\n' +
          upd.tagName +
          '\n\nOn your Samsung S25 FE, open Apps2Samsung -> select this TV -> tap Update (or install the new .wgt from your GitHub Releases).\n\n' +
          (upd.notes || upd.releaseUrl)
      );
    });
    header.appendChild(updBtn);
  }
  wrap.appendChild(header);

  var stats = document.createElement('div');
  stats.className = 'stats-strip';
  var statCards = [
    { label: 'Active Providers', val: String(enabledCount), cls: enabledCount > 0 ? 'green' : '' },
    { label: 'My List', val: String(favs.length), cls: '' },
    { label: 'In Progress', val: String(resumeCount), cls: '' },
    { label: 'Sleep Timer', val: host.sleepLabel || 'Off', cls: host.sleepLabel ? 'red' : '' }
  ];
  for (var si = 0; si < statCards.length; si++) {
    var sc = document.createElement('div');
    sc.className = 'stat-card';
    sc.innerHTML =
      '<div class="stat-label">' +
      escapeHtml(statCards[si].label) +
      '</div><div class="stat-val ' +
      statCards[si].cls +
      '">' +
      escapeHtml(statCards[si].val) +
      '</div>';
    stats.appendChild(sc);
  }
  wrap.appendChild(stats);

  var actions: Array<{ title: string; sub: string; badge: string; onSelect: () => void }> = [];

  if (settings.last_channel_url && settings.last_channel_title) {
    actions.push({
      title: '▶  Resume Last Channel: ' + settings.last_channel_title,
      sub: 'Pick up where you left off',
      badge: 'PLAY',
      onSelect: () => {
        host.playSession({
          title: settings.last_channel_title || 'Last Channel',
          url: settings.last_channel_url || '',
          backSection: enabledCount > 0 ? 'GUIDE' : 'FREE TV'
        });
      }
    });
  }

  actions.push(
    {
      title: 'TV Guide',
      sub: '3-column provider guide with Live Now & Next and catch-up playback',
      badge: enabledCount > 0 ? 'OPEN' : 'SETUP',
      onSelect: () => host.navigate(enabledCount > 0 ? 'GUIDE' : 'PROVIDER')
    },
    {
      title: 'Free TV',
      sub: 'Canada & US public channels & FAST feeds + stream health check',
      badge: 'BROWSE',
      onSelect: () => host.navigate('FREE TV')
    },
    {
      title: 'Free VOD (Archive)',
      sub: 'Public-domain movies, vintage TV & sci-fi classics from Archive.org',
      badge: 'FREE VOD',
      onSelect: () => host.navigate('FREE VOD')
    },
    {
      title: 'Movies',
      sub: 'Xtream VOD movies with 7 sort modes and resume tracking',
      badge: 'VOD',
      onSelect: () => host.navigate('MOVIES')
    },
    {
      title: 'TV Shows',
      sub: 'Seasons, episodes, and automatic next-episode playback',
      badge: 'SERIES',
      onSelect: () => host.navigate('SERIES')
    },
    {
      title: 'My List',
      sub: 'Your saved favourite live channels and streams',
      badge: String(favs.length),
      onSelect: () => host.navigate('FAVOURITES')
    },
    {
      title: 'Sources & Playlists',
      sub: 'Manage Xtream Codes / M3U links and import/export backups',
      badge: String(playlists.length),
      onSelect: () => host.navigate('PROVIDER')
    },
    {
      title: 'Settings',
      sub: 'Overscan margins, parental PIN, refresh schedule, and sleep timer',
      badge: 'CONFIG',
      onSelect: () => host.navigate('SETTINGS')
    }
  );

  var rowBtns: HTMLElement[] = [];
  for (var ai = 0; ai < actions.length; ai++) {
    ((act: { title: string; sub: string; badge: string; onSelect: () => void }, idx: number) => {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'action-row';
      btn.innerHTML =
        '<div><div class="action-row-title">' +
        escapeHtml(act.title) +
        '</div><div class="action-row-sub">' +
        escapeHtml(act.sub) +
        '</div></div><div class="action-row-badge">' +
        escapeHtml(act.badge) +
        '</div>';
      btn.addEventListener('click', act.onSelect);
      btn.addEventListener('keydown', (e: KeyboardEvent) => {
        var code = e.keyCode || e.which;
        if (code === TV_KEYS.LEFT) {
          e.preventDefault();
          e.stopPropagation();
          host.focusNavRail();
        } else if (code === TV_KEYS.UP) {
          e.preventDefault();
          e.stopPropagation();
          if (idx > 0) {
            focusElement(rowBtns[idx - 1]);
            rowBtns[idx - 1].scrollIntoView({ block: 'nearest' });
          } else if (host.pendingUpdate) {
            focusElement(header.querySelector('.tv-btn') as HTMLElement);
          }
        } else if (code === TV_KEYS.DOWN) {
          e.preventDefault();
          e.stopPropagation();
          if (idx < rowBtns.length - 1) {
            focusElement(rowBtns[idx + 1]);
            rowBtns[idx + 1].scrollIntoView({ block: 'nearest' });
          }
        }
      });
      rowBtns.push(btn);
      wrap.appendChild(btn);
    })(actions[ai], ai);
  }

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);
  var first = wrap.querySelector('.action-row, .tv-btn') as HTMLElement | null;
  focusElement(first);
}

function normalizeSearchText(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreSearchMatch(
  rawQuery: string,
  normQuery: string,
  tokens: string[],
  primaryText: string,
  secondaryText?: string
): number {
  var pRaw = (primaryText || '').toLowerCase();
  var pNorm = normalizeSearchText(primaryText);
  if (pNorm === normQuery || pRaw === rawQuery) return 400;
  if (pNorm.indexOf(normQuery) === 0 || pRaw.indexOf(rawQuery) === 0) return 300;
  if (pNorm.indexOf(normQuery) !== -1 || pRaw.indexOf(rawQuery) !== -1) return 220;

  var combinedRaw = pRaw + ' ' + (secondaryText || '').toLowerCase();
  var combinedNorm = (pNorm + ' ' + normalizeSearchText(secondaryText || '')).trim();
  if (tokens.length > 0 && combinedNorm) {
    var allInTitle = true;
    for (var ti = 0; ti < tokens.length; ti++) {
      if (pNorm.indexOf(tokens[ti]) === -1) {
        allInTitle = false;
        break;
      }
    }
    if (allInTitle) return 160;

    var allInCombined = true;
    for (var ci = 0; ci < tokens.length; ci++) {
      if (combinedNorm.indexOf(tokens[ci]) === -1 && combinedRaw.indexOf(tokens[ci]) === -1) {
        allInCombined = false;
        break;
      }
    }
    if (allInCombined) return 80;
  }

  if (combinedRaw.indexOf(rawQuery) !== -1) return 60;
  return 0;
}

function normalizeSearchScope(scope: string): string {
  if (scope === 'SERIES') return 'TV SHOWS';
  if (scope === 'TV GUIDE') return 'CHANNELS';
  if (
    scope === 'ALL' ||
    scope === 'TV SHOWS' ||
    scope === 'MOVIES' ||
    scope === 'CHANNELS' ||
    scope === 'FREE TV' ||
    scope === 'FREE VOD'
  ) {
    return scope;
  }
  return 'ALL';
}

export function renderSearchScreen(host: BrowseHost): void {
  var wrap = document.createElement('div');
  wrap.className = 'page-scroll';
  var scopes = ['ALL', 'TV SHOWS', 'MOVIES', 'CHANNELS', 'FREE TV', 'FREE VOD'];
  var activeScope = normalizeSearchScope(savedSearchScope || 'ALL');
  var queryText = '';
  var searchSeq = 0;
  var debounceTimer: number | null = null;

  var header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML =
    '<div><div class="page-section-tag">SEARCH</div><div class="page-heading">Search Channels & On Demand</div>' +
    '<div class="page-subtitle">Grouped like TiviMate (TV Shows → Movies → Channels) • Press ▸ or Hold OK for My List & options</div></div>';
  wrap.appendChild(header);

  var scopeRow = document.createElement('div');
  scopeRow.className = 'controls-row';
  wrap.appendChild(scopeRow);

  var form = document.createElement('form');
  form.className = 'controls-row';
  form.action = '#';

  var inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'tv-input';
  inp.style.flex = '1';
  inp.style.minWidth = '320px';
  inp.placeholder = 'Type channel, movie, show, or programme…';
  inp.setAttribute('enterkeyhint', 'search');
  inp.setAttribute('data-tv-search-input', '1');
  inp.autocomplete = 'off';

  var goBtn = document.createElement('button');
  goBtn.type = 'submit';
  goBtn.className = 'tv-btn primary';
  goBtn.textContent = '🔎  Search';

  var clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'tv-btn';
  clearBtn.textContent = '✕  Clear';

  form.appendChild(inp);
  form.appendChild(goBtn);
  form.appendChild(clearBtn);
  wrap.appendChild(form);

  var statusLine = document.createElement('div');
  statusLine.className = 'page-subtitle';
  statusLine.style.marginBottom = '14px';
  wrap.appendChild(statusLine);

  var resultsHost = document.createElement('div');
  wrap.appendChild(resultsHost);

  var vodMoviesCache: VodCatalog | null = null;
  var vodSeriesCache: VodCatalog | null = null;
  var scopeBtnMap: Record<string, HTMLButtonElement> = {};

  var syncScopeCounts = (counts?: Record<string, number>) => {
    for (var s = 0; s < scopes.length; s++) {
      var scId = scopes[s];
      var b = scopeBtnMap[scId];
      if (!b) continue;
      if (counts && typeof counts[scId] === 'number') {
        b.textContent = scId + ' (' + counts[scId] + ')';
      } else {
        b.textContent = scId;
      }
    }
  };

  var focusActiveScope = () => {
    var activeBtn = (scopeRow.querySelector('.tv-btn.active') ||
      scopeRow.firstElementChild) as HTMLElement | null;
    focusElement(activeBtn);
  };

  var scrollGroupHeaderAndRow = (headerEl: HTMLElement | null, rowEl: HTMLElement) => {
    if (headerEl && typeof headerEl.scrollIntoView === 'function') {
      try {
        headerEl.scrollIntoView({ block: 'nearest' });
      } catch (_e1) {
        headerEl.scrollIntoView(false);
      }
    }
    if (typeof rowEl.scrollIntoView === 'function') {
      try {
        rowEl.scrollIntoView({ block: 'nearest' });
      } catch (_e2) {
        rowEl.scrollIntoView(false);
      }
    }
  };

  var renderScopes = (preserveFocus?: boolean) => {
    scopeRow.innerHTML = '';
    scopeBtnMap = {};
    var scopeBtns: HTMLElement[] = [];
    for (var i = 0; i < scopes.length; i++) {
      ((sc: string, sIdx: number) => {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tv-btn' + (sc === activeScope ? ' active' : '');
        btn.textContent = sc;
        btn.addEventListener('click', () => {
          activeScope = sc;
          savedSearchScope = sc;
          savedSearchFocusKey = '';
          renderScopes(true);
          runSearch('none');
        });
        btn.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (isLeftKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            if (sIdx > 0) focusElement(scopeBtns[sIdx - 1]);
            else host.focusNavRail();
          } else if (isRightKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            if (sIdx < scopeBtns.length - 1) focusElement(scopeBtns[sIdx + 1]);
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            focusElement(inp);
          }
        });
        scopeBtnMap[sc] = btn;
        scopeBtns.push(btn);
        scopeRow.appendChild(btn);
      })(scopes[i], i);
    }
    if (preserveFocus) focusActiveScope();
  };

  var runSearch = async (focusMode?: 'first' | 'restore' | 'none') => {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    var seq = ++searchSeq;
    queryText = inp.value.trim();
    if (!queryText) {
      savedSearchQuery = '';
      savedSearchFocusKey = '';
      syncScopeCounts();
      statusLine.textContent = 'Enter a keyword above to search.';
      resultsHost.innerHTML = '';
      return;
    }
    savedSearchQuery = queryText;
    savedSearchScope = activeScope;

    var qRaw = queryText.toLowerCase();
    var qNorm = normalizeSearchText(queryText);
    var tokens = qNorm ? qNorm.split(' ') : [qRaw];
    var scope = normalizeSearchScope(activeScope);

    statusLine.textContent = 'Searching…';
    resultsHost.innerHTML = '';

    var tasks: Array<Promise<void>> = [];
    var loadErrors: string[] = [];

    if ((scope === 'ALL' || scope === 'CHANNELS') && host.storage.getEnabledPlaylists().length > 0 && !host.liveCatalog) {
      tasks.push(
        fetchProviderLiveCatalog(host.storage, false)
          .then((cat) => { host.setLiveCatalog(cat); })
          .catch((err) => { loadErrors.push('Channels: ' + (err instanceof Error ? err.message : String(err))); })
      );
    }

    if (scope === 'ALL' || scope === 'FREE TV') {
      if (!host.freeCatalog) {
        tasks.push(
          loadFreeTvCatalog(host.storage, false)
            .then((cat) => { host.setFreeCatalog(cat); })
            .catch((err) => { loadErrors.push('Free TV: ' + (err instanceof Error ? err.message : String(err))); })
        );
      }
    }

    var vodAvailable = hasVodSources(host.storage);
    if (vodAvailable && (scope === 'ALL' || scope === 'MOVIES') && !vodMoviesCache) {
      tasks.push(
        fetchCombinedVodCatalog(host.storage, false, false)
          .then((cat) => { vodMoviesCache = cat; })
          .catch((err) => { loadErrors.push('Movies: ' + (err instanceof Error ? err.message : String(err))); })
      );
    }

    if (vodAvailable && (scope === 'ALL' || scope === 'TV SHOWS') && !vodSeriesCache) {
      tasks.push(
        fetchCombinedVodCatalog(host.storage, true, false)
          .then((cat) => { vodSeriesCache = cat; })
          .catch((err) => { loadErrors.push('TV Shows: ' + (err instanceof Error ? err.message : String(err))); })
      );
    }

    var archiveQueryItems: ArchiveVodItem[] = [];
    if (scope === 'ALL' || scope === 'FREE VOD') {
      tasks.push(
        searchArchiveVod(host.storage, 'all', 'popular', qRaw, 0, scope === 'FREE VOD' ? 40 : 12, false)
          .then((res) => { archiveQueryItems = res.items; })
          .catch(() => {})
      );
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
    if (seq !== searchSeq || !host.contentEl.contains(wrap)) return;

    interface SearchHit {
      kind: 'LIVE' | 'FREE' | 'MOVIE' | 'SERIES' | 'ARCHIVE';
      name: string;
      displayTitle?: string;
      sub: string;
      badgeLabel?: string;
      rating?: string;
      urlOrId: string;
      logo: string;
      streamId?: string;
      channelItem?: ChannelItem;
      score: number;
    }

    var seriesHits: SearchHit[] = [];
    var movieHits: SearchHit[] = [];
    var archiveHits: SearchHit[] = [];
    var channelHits: SearchHit[] = [];
    var programmeHits: SearchHit[] = [];
    var freeHits: SearchHit[] = [];

    if (vodAvailable && (scope === 'ALL' || scope === 'TV SHOWS') && vodSeriesCache) {
      for (var sri = 0; sri < vodSeriesCache.items.length; sri++) {
        var sr = vodSeriesCache.items[sri];
        var sScore = scoreSearchMatch(qRaw, qNorm, tokens, sr.name, sr.genre);
        if (sScore > 0) {
          seriesHits.push({
            kind: 'SERIES',
            name: sr.name,
            sub: sr.genre || 'TV Show • Seasons & Episodes',
            badgeLabel: 'SEASONS ▸',
            rating: sr.rating,
            urlOrId: sr.id,
            logo: sr.logo,
            score: sScore
          });
        }
      }
      seriesHits.sort((a, b) => b.score - a.score);
    }

    if (vodAvailable && (scope === 'ALL' || scope === 'MOVIES') && vodMoviesCache) {
      for (var mi = 0; mi < vodMoviesCache.items.length; mi++) {
        var mv = vodMoviesCache.items[mi];
        var mScore = scoreSearchMatch(qRaw, qNorm, tokens, mv.name, mv.genre);
        if (mScore > 0) {
          var prog = host.storage.getVodProgress(mv.url);
          var mvBadge = '▶ PLAY';
          if (prog && prog.watched) mvBadge = '✓ WATCHED';
          else if (host.storage.hasResumePoint(prog)) {
            mvBadge = '▶ ' + formatDurationMs(prog!.pos);
          }
          movieHits.push({
            kind: 'MOVIE',
            name: mv.name,
            sub: mv.genre || 'Movie',
            badgeLabel: mvBadge,
            rating: mv.rating,
            urlOrId: mv.url,
            logo: mv.logo,
            streamId: mv.id,
            score: mScore
          });
        }
      }
      movieHits.sort((a, b) => b.score - a.score);
    }

    if ((scope === 'ALL' || scope === 'CHANNELS') && host.liveCatalog) {
      var lCh = host.liveCatalog.channels;
      for (var li = 0; li < lCh.length; li++) {
        var ch = lCh[li];
        var epg = ch.streamId ? host.epgCache[ch.streamId] : null;
        var lNameScore = scoreSearchMatch(qRaw, qNorm, tokens, ch.name, ch.category);
        if (lNameScore > 0) {
          channelHits.push({
            kind: 'LIVE',
            name: ch.name,
            sub: ch.category + (epg && epg.now ? ' • ' + epg.now : ''),
            badgeLabel: '▶ LIVE',
            urlOrId: ch.url,
            logo: ch.logo,
            streamId: ch.streamId,
            channelItem: ch,
            score: lNameScore
          });
        } else if (epg && (epg.now || epg.next)) {
          var epgLabel = epg.now || epg.next;
          var epgScore = scoreSearchMatch(qRaw, qNorm, tokens, epgLabel, ch.name + ' ' + ch.category);
          if (epgScore > 0) {
            programmeHits.push({
              kind: 'LIVE',
              name: ch.name,
              displayTitle: epgLabel,
              sub: ch.name + (ch.category ? ' • ' + ch.category : ''),
              badgeLabel: epg.now ? 'ON NOW ▸' : 'UP NEXT ▸',
              urlOrId: ch.url,
              logo: ch.logo,
              streamId: ch.streamId,
              channelItem: ch,
              score: epgScore
            });
          }
        }
      }
      channelHits.sort((a, b) => b.score - a.score);
      programmeHits.sort((a, b) => b.score - a.score);
    }

    if ((scope === 'ALL' || scope === 'FREE TV') && host.freeCatalog) {
      var fCh = host.freeCatalog.channels;
      for (var fi = 0; fi < fCh.length; fi++) {
        var fc = fCh[fi];
        var fScore = scoreSearchMatch(qRaw, qNorm, tokens, fc.name, fc.sourceLabel + ' ' + fc.category);
        if (fScore > 0) {
          freeHits.push({
            kind: 'FREE',
            name: fc.name,
            sub: fc.sourceLabel + (fc.category ? ' • ' + fc.category : ''),
            badgeLabel: '▶ FREE TV',
            urlOrId: fc.url,
            logo: fc.logo,
            channelItem: fc,
            score: fScore
          });
        }
      }
      freeHits.sort((a, b) => b.score - a.score);
    }

    if (archiveQueryItems.length > 0 && (scope === 'ALL' || scope === 'FREE VOD')) {
      for (var ai = 0; ai < archiveQueryItems.length; ai++) {
        var ar = archiveQueryItems[ai];
        archiveHits.push({
          kind: 'ARCHIVE',
          name: ar.title,
          displayTitle: ar.title + (ar.year && ar.title.indexOf(ar.year) === -1 ? ' (' + ar.year + ')' : ''),
          sub:
            'Internet Archive • ' +
            (ar.collectionLabel || 'Public Domain') +
            (ar.avgRating > 0 ? ' • ★ ' + ar.avgRating.toFixed(1) : ''),
          badgeLabel: '▶ FREE VOD',
          urlOrId: 'archive_item:' + ar.identifier,
          logo: ar.posterUrl,
          streamId: ar.year,
          score: 100 - ai
        });
      }
    }

    var totalSeries = seriesHits.length;
    var totalMovies = movieHits.length;
    var totalArchive = archiveHits.length;
    var totalChannels = channelHits.length;
    var totalProgrammes = programmeHits.length;
    var totalFree = freeHits.length;
    var totalMatches = totalSeries + totalMovies + totalArchive + totalChannels + totalProgrammes + totalFree;

    var GROUP_PREVIEW_LIMIT = 6;
    var visibleCapFor = (groupKey: string) =>
      scope !== 'ALL' || !!savedExpandedGroups[groupKey] ? 250 : GROUP_PREVIEW_LIMIT;

    interface SearchSectionDef {
      key: string;
      title: string;
      plainLabel: string;
      totalCount: number;
      hits: SearchHit[];
      nextHit?: SearchHit;
    }

    var groups: SearchSectionDef[] = [];
    if (seriesHits.length > 0) {
      var sCap = visibleCapFor('TV_SHOWS');
      groups.push({
        key: 'TV_SHOWS',
        title: '📺  TV Shows',
        plainLabel: 'TV Shows',
        totalCount: totalSeries,
        hits: seriesHits.slice(0, sCap),
        nextHit: seriesHits[sCap]
      });
    }
    if (movieHits.length > 0) {
      var mCap = visibleCapFor('MOVIES');
      groups.push({
        key: 'MOVIES',
        title: '🎬  Movies',
        plainLabel: 'Movies',
        totalCount: totalMovies,
        hits: movieHits.slice(0, mCap),
        nextHit: movieHits[mCap]
      });
    }
    if (archiveHits.length > 0) {
      var aCap = visibleCapFor('FREE_VOD');
      groups.push({
        key: 'FREE_VOD',
        title: '🎞  Free VOD (Internet Archive)',
        plainLabel: 'Free VOD titles',
        totalCount: totalArchive,
        hits: archiveHits.slice(0, aCap),
        nextHit: archiveHits[aCap]
      });
    }
    if (channelHits.length > 0) {
      var cCap = visibleCapFor('CHANNELS');
      groups.push({
        key: 'CHANNELS',
        title: '📡  Channels',
        plainLabel: 'Channels',
        totalCount: totalChannels,
        hits: channelHits.slice(0, cCap),
        nextHit: channelHits[cCap]
      });
    }
    if (programmeHits.length > 0) {
      var pCap = visibleCapFor('PROGRAMMES');
      groups.push({
        key: 'PROGRAMMES',
        title: '🕒  TV Guide Programmes',
        plainLabel: 'Programmes',
        totalCount: totalProgrammes,
        hits: programmeHits.slice(0, pCap),
        nextHit: programmeHits[pCap]
      });
    }
    if (freeHits.length > 0) {
      var fCap = visibleCapFor('FREE_TV');
      groups.push({
        key: 'FREE_TV',
        title: '🛰  Free TV',
        plainLabel: 'Free TV channels',
        totalCount: totalFree,
        hits: freeHits.slice(0, fCap),
        nextHit: freeHits[fCap]
      });
    }

    if (scope === 'ALL') {
      syncScopeCounts({
        ALL: totalMatches,
        'TV SHOWS': totalSeries,
        MOVIES: totalMovies,
        CHANNELS: totalChannels + totalProgrammes,
        'FREE TV': totalFree,
        'FREE VOD': totalArchive
      });
    } else {
      syncScopeCounts();
    }

    statusLine.textContent =
      totalMatches +
      ' result' +
      (totalMatches === 1 ? '' : 's') +
      ' for "' +
      queryText +
      '"' +
      (groups.length > 0 ? ' across ' + groups.length + ' section' + (groups.length === 1 ? '' : 's') : '') +
      (scope === 'ALL' ? '' : ' • ' + scope);

    if (groups.length === 0) {
      var emptyMsg =
        'No matches found for "' +
        escapeHtml(queryText) +
        '". Try fewer words or switch scope above.';
      if (loadErrors.length > 0) {
        emptyMsg += ' (' + escapeHtml(loadErrors[0]) + ')';
      }
      resultsHost.innerHTML = '<div class="text-muted" style="padding:18px 0;">' + emptyMsg + '</div>';
      if (focusMode === 'restore') focusElement(inp);
      return;
    }

    var selectableRows: Array<{ el: HTMLElement; headerEl: HTMLElement | null }> = [];
    var restoreItem: { el: HTMLElement; headerEl: HTMLElement | null } | null = null;

    var bindSearchRowNav = (
      rowEl: HTMLElement,
      rowIdx: number,
      sectionHeader: HTMLElement | null,
      onOptions?: () => void
    ) => {
      rowEl.addEventListener('keydown', (e: KeyboardEvent) => {
        var code = e.keyCode || e.which;
        if (code === TV_KEYS.UP) {
          e.preventDefault();
          e.stopPropagation();
          if (rowIdx > 0) {
            var prev = selectableRows[rowIdx - 1];
            focusElement(prev.el);
            scrollGroupHeaderAndRow(prev.headerEl, prev.el);
          } else {
            focusElement(inp);
            wrap.scrollTop = 0;
          }
        } else if (code === TV_KEYS.DOWN) {
          e.preventDefault();
          e.stopPropagation();
          if (rowIdx < selectableRows.length - 1) {
            var next = selectableRows[rowIdx + 1];
            focusElement(next.el);
            scrollGroupHeaderAndRow(next.headerEl, next.el);
          }
        } else if (isLeftKey(e)) {
          e.preventDefault();
          e.stopPropagation();
          host.focusNavRail();
        } else if ((isRightKey(e) || code === TV_KEYS.INFO) && onOptions) {
          e.preventDefault();
          e.stopPropagation();
          onOptions();
        }
      });
    };

    for (var gi = 0; gi < groups.length; gi++) {
      ((g: SearchSectionDef, gIdx: number) => {
        var groupEl = document.createElement('div');
        groupEl.className = 'search-group';
        groupEl.setAttribute('data-search-group', g.key);

        var gHead = document.createElement('div');
        gHead.className = 'search-group-header';

        var gTitleRow = document.createElement('div');
        gTitleRow.className = 'search-group-title-row';

        var bar = document.createElement('div');
        bar.className = 'search-group-bar';
        gTitleRow.appendChild(bar);

        var gTitle = document.createElement('div');
        gTitle.className = 'search-group-title';
        gTitle.textContent = g.title;
        gTitleRow.appendChild(gTitle);

        var gCount = document.createElement('div');
        gCount.className = 'search-group-count';
        gCount.textContent =
          g.totalCount > g.hits.length
            ? g.hits.length + ' of ' + g.totalCount
            : String(g.totalCount);
        gTitleRow.appendChild(gCount);

        var gHint = document.createElement('div');
        gHint.className = 'search-group-hint';
        gHint.textContent = gIdx === 0 ? '▸ or Hold OK: My List & Options' : '';

        gHead.appendChild(gTitleRow);
        gHead.appendChild(gHint);
        groupEl.appendChild(gHead);

        for (var hi = 0; hi < g.hits.length; hi++) {
          ((h: SearchHit, itemInGroupIdx: number) => {
            var hitKey = (g.key === 'PROGRAMMES' ? 'PROG:' : h.kind + ':') + h.urlOrId;
            var row = document.createElement('button');
            row.type = 'button';
            row.className = 'media-row';
            row.setAttribute('data-search-key', hitKey);
            row.appendChild(makeLogoElement(h.name, h.logo, true));

            var info = document.createElement('div');
            info.className = 'media-info';
            var titleEl = document.createElement('div');
            titleEl.className = 'media-title';
            var syncRowFavUi = () => {
              titleEl.textContent = (h.displayTitle || h.name) + (host.storage.isFavourite(h.name) ? '  ★' : '');
            };
            syncRowFavUi();

            var subEl = document.createElement('div');
            subEl.className = 'media-sub';
            subEl.textContent = h.sub + (h.rating ? ' • ★ ' + h.rating : '');
            info.appendChild(titleEl);
            info.appendChild(subEl);
            row.appendChild(info);

            var badge = document.createElement('div');
            badge.className = 'action-row-badge';
            badge.textContent = h.badgeLabel || (h.kind === 'SERIES' ? 'SEASONS ▸' : '▶ PLAY');
            row.appendChild(badge);

            var optHint = document.createElement('div');
            optHint.className = 'search-opt-hint';
            optHint.textContent = '▸ Options';
            row.appendChild(optHint);

            var saveSearchCursor = () => {
              savedSearchQuery = inp.value.trim() || queryText;
              savedSearchScope = activeScope;
              savedSearchFocusKey = hitKey;
            };

            var openHit = () => {
              saveSearchCursor();
              if (h.kind === 'SERIES') {
                openSeriesDetailScreen(host, h.name, h.urlOrId, false, 'SEARCH');
                return;
              }
              if (h.kind === 'MOVIE') {
                playVodWithResumeCheck(host, h.name, h.urlOrId, h.sub, 'SEARCH');
                return;
              }
              if (h.kind === 'ARCHIVE') {
                openArchiveItemAndPlay(host, h.name, h.urlOrId, h.streamId || '', 'SEARCH');
                return;
              }
              host.playSession({
                title: h.name,
                url: h.urlOrId,
                subtitle: h.sub,
                streamId: h.streamId,
                backSection: 'SEARCH'
              });
            };

            var openSearchHitOptions = () => {
              saveSearchCursor();
              if (h.kind === 'SERIES') {
                var isFavSeries = host.storage.isFavourite(h.name);
                showMenu('★', h.name, [
                  { label: '📺  Open Seasons & Episodes' },
                  { label: isFavSeries ? '☆  Remove from My List' : '★  Add to My List' }
                ]).then((choice) => {
                  if (choice === 0) {
                    openSeriesDetailScreen(host, h.name, h.urlOrId, false, 'SEARCH');
                  } else if (choice === 1) {
                    host.storage.setFavourite(
                      h.name,
                      h.urlOrId,
                      { logoUrl: h.logo, streamId: h.urlOrId, sourceLabel: 'TV Show' },
                      !isFavSeries
                    );
                    syncRowFavUi();
                    showToast(isFavSeries ? 'Removed from My List' : 'Added to My List ★');
                  }
                });
                return;
              }
              if (h.kind === 'ARCHIVE') {
                var isFavArch = host.storage.isFavourite(h.name);
                showMenu('★', h.name, [
                  { label: '▶  Play / Select Video Files' },
                  { label: isFavArch ? '☆  Remove from My List' : '★  Add to My List' }
                ]).then((choice) => {
                  if (choice === 0) {
                    openArchiveItemAndPlay(host, h.name, h.urlOrId, h.streamId || '', 'SEARCH');
                  } else if (choice === 1) {
                    host.storage.setFavourite(
                      h.name,
                      h.urlOrId,
                      { logoUrl: h.logo, streamId: h.streamId || '', sourceLabel: 'Free VOD' },
                      !isFavArch
                    );
                    syncRowFavUi();
                    showToast(isFavArch ? 'Removed from My List' : 'Added to My List ★');
                  }
                });
                return;
              }
              if (h.kind === 'MOVIE') {
                var isFavMovie = host.storage.isFavourite(h.name);
                showMenu('★', h.name, [
                  { label: '▶  Play Movie' },
                  { label: isFavMovie ? '☆  Remove from My List' : '★  Add to My List' }
                ]).then((choice) => {
                  if (choice === 0) {
                    playVodWithResumeCheck(host, h.name, h.urlOrId, h.sub, 'SEARCH');
                  } else if (choice === 1) {
                    host.storage.setFavourite(
                      h.name,
                      h.urlOrId,
                      { logoUrl: h.logo, streamId: h.streamId || '', sourceLabel: 'Movie' },
                      !isFavMovie
                    );
                    syncRowFavUi();
                    showToast(isFavMovie ? 'Removed from My List' : 'Added to My List ★');
                  }
                });
                return;
              }
              var chObj: ChannelItem = h.channelItem || {
                name: h.name,
                category: h.sub,
                url: h.urlOrId,
                logo: h.logo,
                streamId: h.streamId || '',
                hasCatchup: false,
                epgChannelId: '',
                sourceLabel: h.sub
              };
              openChannelOptionsDialog(host, chObj, syncRowFavUi, undefined, undefined, 'SEARCH');
            };

            var rowHdr = itemInGroupIdx === 0 ? gHead : null;
            var rIdx = selectableRows.length;
            attachLongPressOk(row, openHit, openSearchHitOptions);
            bindSearchRowNav(row, rIdx, rowHdr, openSearchHitOptions);

            var entryObj = { el: row, headerEl: rowHdr };
            if (savedSearchFocusKey && hitKey === savedSearchFocusKey) {
              restoreItem = entryObj;
            }
            selectableRows.push(entryObj);
            groupEl.appendChild(row);
          })(g.hits[hi], hi);
        }

        if (g.totalCount > g.hits.length && scope === 'ALL') {
          var expandRow = document.createElement('button');
          expandRow.type = 'button';
          expandRow.className = 'media-row search-expand-row';
          expandRow.setAttribute('data-search-expand', g.key);
          expandRow.innerHTML =
            '<div class="media-info"><div class="media-title">＋  Show all ' +
            g.totalCount +
            ' ' +
            escapeHtml(g.plainLabel) +
            '</div><div class="media-sub">' +
            (g.totalCount - g.hits.length) +
            ' more matches available in ' +
            escapeHtml(g.plainLabel) +
            '</div></div><div class="action-row-badge">EXPAND ▾</div>';
          expandRow.addEventListener('click', () => {
            savedExpandedGroups[g.key] = true;
            if (g.nextHit) {
              savedSearchFocusKey =
                (g.key === 'PROGRAMMES' ? 'PROG:' : g.nextHit.kind + ':') + g.nextHit.urlOrId;
            }
            runSearch('restore');
          });
          var expIdx = selectableRows.length;
          bindSearchRowNav(expandRow, expIdx, null);
          selectableRows.push({ el: expandRow, headerEl: null });
          groupEl.appendChild(expandRow);
        }

        resultsHost.appendChild(groupEl);
      })(groups[gi], gi);
    }

    if (focusMode === 'first' && selectableRows.length > 0) {
      if (document.activeElement === inp) inp.blur();
      focusElement(selectableRows[0].el);
      scrollGroupHeaderAndRow(selectableRows[0].headerEl, selectableRows[0].el);
    } else if (focusMode === 'restore') {
      if (restoreItem) {
        if (document.activeElement === inp) inp.blur();
        focusElement(restoreItem.el);
        scrollGroupHeaderAndRow(restoreItem.headerEl, restoreItem.el);
      } else if (selectableRows.length > 0) {
        if (document.activeElement === inp) inp.blur();
        focusElement(selectableRows[0].el);
        scrollGroupHeaderAndRow(selectableRows[0].headerEl, selectableRows[0].el);
      } else {
        focusElement(inp);
      }
    }
  };

  form.addEventListener('submit', (e: Event) => {
    e.preventDefault();
    runSearch('first');
  });
  inp.addEventListener('input', () => {
    savedSearchFocusKey = '';
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    if (!inp.value.trim()) {
      searchSeq++;
      savedSearchQuery = '';
      syncScopeCounts();
      statusLine.textContent = 'Enter a keyword above to search.';
      resultsHost.innerHTML = '';
      return;
    }
    debounceTimer = window.setTimeout(() => {
      runSearch('none');
    }, 280);
  });
  inp.addEventListener('change', () => {
    if (inp.value.trim()) runSearch('none');
  });
  clearBtn.addEventListener('click', () => {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    searchSeq++;
    clearSavedSearchState();
    activeScope = 'ALL';
    renderScopes(false);
    inp.value = '';
    resultsHost.innerHTML = '';
    statusLine.textContent = 'Enter a keyword above to search.';
    focusElement(inp);
  });
  inp.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.ENTER || code === 65376 || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      runSearch('first');
    } else if (isLeftKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      inp.blur();
      host.focusNavRail();
    } else if (isRightKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      inp.blur();
      focusElement(goBtn);
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      var firstRes = resultsHost.querySelector('.media-row') as HTMLElement | null;
      inp.blur();
      if (firstRes) focusElement(firstRes);
      else focusElement(goBtn);
    } else if (code === TV_KEYS.UP) {
      e.preventDefault();
      e.stopPropagation();
      inp.blur();
      focusActiveScope();
    }
  });
  goBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (isLeftKey(e)) { e.preventDefault(); e.stopPropagation(); focusElement(inp); }
    else if (isRightKey(e)) { e.preventDefault(); e.stopPropagation(); focusElement(clearBtn); }
    else if (code === TV_KEYS.UP) { e.preventDefault(); e.stopPropagation(); focusActiveScope(); }
    else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement((resultsHost.querySelector('.media-row') as HTMLElement | null) || goBtn);
    }
  });
  clearBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (isLeftKey(e)) { e.preventDefault(); e.stopPropagation(); focusElement(goBtn); }
    else if (code === TV_KEYS.UP) { e.preventDefault(); e.stopPropagation(); focusActiveScope(); }
    else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement((resultsHost.querySelector('.media-row') as HTMLElement | null) || clearBtn);
    }
  });

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);
  if (savedSearchQuery) {
    activeScope = normalizeSearchScope(savedSearchScope || 'ALL');
    inp.value = savedSearchQuery;
    renderScopes(false);
    runSearch('restore');
  } else {
    renderScopes(false);
    statusLine.textContent = 'Enter a keyword above to search.';
    focusElement(inp);
  }
}

function openChannelOptionsDialog(
  host: BrowseHost,
  ch: ChannelItem,
  onChanged: () => void,
  channelPool?: ChannelItem[],
  chIdx?: number,
  backSectionOverride?: PlayerBackTarget
): void {
  var backTarget: PlayerBackTarget = backSectionOverride || 'GUIDE';
  var isFav = host.storage.isFavourite(ch.name);
  var versions = host.getVersions(ch.name, ch.url);
  var opts: Array<{ label: string; badge?: string }> = [
    { label: isFav ? '☆  Remove from My List' : '★  Add to My List' },
    { label: '▶  Play ' + ch.name },
    { label: '⇄  Other Versions (' + versions.length + ')' }
  ];
  if (ch.streamId) {
    opts.push({ label: 'ⓘ  Programme & Catch-up Details' });
  }

  showMenu('★', ch.name, opts).then((choice) => {
    if (choice === null) return;
    if (choice === 0) {
      host.storage.setFavourite(
        ch.name,
        ch.url,
        { logoUrl: ch.logo, streamId: ch.streamId, sourceLabel: ch.sourceLabel || ch.category },
        !isFav
      );
      showToast(isFav ? 'Removed from My List' : 'Added to My List ★');
      onChanged();
    } else if (choice === 1) {
      host.playSession({
        title: ch.name,
        url: ch.url,
        subtitle: ch.sourceLabel || ch.category,
        streamId: ch.streamId,
        channelList: (channelPool || []).map((c) => ({
          name: c.name,
          url: c.url,
          streamId: c.streamId,
          subtitle: c.category
        })),
        channelIndex: chIdx,
        backSection: backTarget
      });
    } else if (choice === 2) {
      if (versions.length === 0) {
        showMessage('⇄', 'Other Versions', 'No alternate stream versions matched "' + ch.name + '".');
        return;
      }
      showMenu(
        '⇄',
        'Switch Stream Version',
        versions.map((v) => ({ label: v.name, badge: v.sourceLabel }))
      ).then((vIdx) => {
        if (vIdx !== null && versions[vIdx]) {
          host.playSession({
            title: versions[vIdx].name,
            url: versions[vIdx].url,
            subtitle: versions[vIdx].sourceLabel,
            backSection: backTarget
          });
        }
      });
    } else if (choice === 3 && ch.streamId) {
      openProgrammeDetailsDialog(host, ch);
    }
  });
}

function openProgrammeDetailsDialog(host: BrowseHost, ch: ChannelItem): void {
  var primary = host.storage.getPrimaryXtreamSource();
  var server = ch.xtreamServer || (primary ? primary.server : '');
  var user = ch.xtreamUser || (primary ? primary.user : '');
  var pass = ch.xtreamPass || (primary ? primary.pass : '');

  if (!server || !user || !pass || !ch.streamId) {
    showMessage('ⓘ', ch.name, 'Programme details require an Xtream Codes stream ID.');
    return;
  }

  showToast('Loading EPG & Catch-up…');
  fetchProgrammeDetails(server, user, pass, ch.streamId, ch.hasCatchup)
    .then((res) => {
      if (res.programmes.length === 0) {
        showMessage('ⓘ', ch.name, 'No EPG programme entries returned by provider.');
        return;
      }
      if (res.catchups.length > 0) {
        var menuOpts: Array<{ label: string; badge?: string }> = res.catchups.map((c) => ({
          label: '⟲  Catch-up: ' + c.label,
          badge: 'PLAY'
        }));
        menuOpts.push({ label: 'ⓘ  View Full Text Schedule (' + res.programmes.length + ' items)' });
        showMenu('ⓘ', ch.name + ' • Catch-up & Guide', menuOpts).then((idx) => {
          if (idx === null) return;
          if (idx < res.catchups.length) {
            var cu = res.catchups[idx];
            host.playSession({
              title: ch.name + ' (Catch-up)',
              url: cu.url,
              subtitle: cu.title,
              isVod: true,
              backSection: 'GUIDE'
            });
          } else {
            showProgramText(ch.name, res.programmes);
          }
        });
      } else {
        showProgramText(ch.name, res.programmes);
      }
    })
    .catch((err) => {
      showMessage('ⓘ', ch.name, 'Failed to load programme details: ' + (err instanceof Error ? err.message : String(err)));
    });
}

function showProgramText(
  title: string,
  programmes: Array<{ title: string; startStr: string; endStr: string; description: string; hasArchive: boolean }>
): void {
  var slice = programmes.slice(-10);
  var text = slice
    .map((p) => {
      var time = p.startStr || p.endStr ? p.startStr + (p.startStr && p.endStr ? ' - ' : '') + p.endStr : '';
      return p.title + (p.hasArchive ? ' [Catch-up]' : '') + (time ? '\n' + time : '') + '\n' + p.description;
    })
    .join('\n\n────────────────────────\n\n');
  showMessage('ⓘ', title, text);
}

export async function renderTvGuideScreen(host: BrowseHost, forceRefresh?: boolean): Promise<void> {
  host.contentEl.innerHTML =
    '<div class="page-scroll"><div class="page-heading">TV Guide</div><div class="page-subtitle" style="margin-top:10px;">Loading provider channels…</div></div>';

  if (host.storage.getEnabledPlaylists().length === 0) {
    host.contentEl.innerHTML =
      '<div class="page-scroll">' +
      '<div class="page-section-tag">TV GUIDE</div>' +
      '<div class="page-heading">No Playlists Added Yet</div>' +
      '<div class="page-subtitle" style="margin:10px 0 20px 0;">Connect your Xtream Codes account or M3U playlist in Sources, or browse Free TV right away.</div>' +
      '<div class="inline-btn-group">' +
      '<button type="button" class="tv-btn primary" data-go="PROVIDER">+ Add IPTV Source</button>' +
      '<button type="button" class="tv-btn" data-go="FREE TV">Open Free TV</button>' +
      '</div></div>';
    var addBtn = host.contentEl.querySelector('[data-go="PROVIDER"]') as HTMLElement;
    var freeBtn = host.contentEl.querySelector('[data-go="FREE TV"]') as HTMLElement;
    addBtn.addEventListener('click', () => host.navigate('PROVIDER'));
    freeBtn.addEventListener('click', () => host.navigate('FREE TV'));
    focusElement(addBtn);
    return;
  }

  var catalog: ProviderLiveCatalog;
  try {
    catalog = await fetchProviderLiveCatalog(host.storage, !!forceRefresh);
    host.setLiveCatalog(catalog);
  } catch (err) {
    host.contentEl.innerHTML =
      '<div class="page-scroll"><div class="page-heading">Could Not Load TV Guide</div>' +
      '<div class="page-subtitle text-red" style="margin:10px 0 16px 0;">' +
      escapeHtml(err instanceof Error ? err.message : String(err)) +
      '</div><button type="button" class="tv-btn primary" id="retry-guide">↻ Retry</button></div>';
    var rBtn = document.getElementById('retry-guide') as HTMLElement;
    rBtn.addEventListener('click', () => renderTvGuideScreen(host, true));
    focusElement(rBtn);
    return;
  }

  var workspace = document.createElement('div');
  workspace.className = 'guide-workspace';

  var catPane = document.createElement('div');
  catPane.className = 'cat-pane';
  var catHeader = document.createElement('div');
  catHeader.className = 'cat-header';
  catHeader.innerHTML = '<span class="cat-header-title">CATEGORIES</span><span class="cat-row-count" id="guide-total-lbl"></span>';
  var catListEl = document.createElement('div');
  catListEl.className = 'cat-list';
  catPane.appendChild(catHeader);
  catPane.appendChild(catListEl);
  workspace.appendChild(catPane);

  var rightPane = document.createElement('div');
  rightPane.className = 'guide-content';

  var banner = document.createElement('div');
  banner.className = 'guide-banner';
  var bannerLogoSlot = document.createElement('div');
  var bannerInfo = document.createElement('div');
  bannerInfo.className = 'guide-banner-info';
  bannerInfo.innerHTML =
    '<div class="guide-banner-title-row"><div class="guide-banner-title" id="gb-title">Select a channel</div>' +
    '<span class="group-pill" id="gb-group"></span></div>' +
    '<div class="guide-banner-now" id="gb-now">No programme loaded</div>' +
    '<div class="guide-banner-next" id="gb-next"></div>';
  var bannerRight = document.createElement('div');
  bannerRight.className = 'guide-banner-right';
  bannerRight.innerHTML =
    '<div class="guide-clock" id="gb-clock">' +
    formatShortNowClock() +
    '</div>' +
    '<div class="guide-btn-row">' +
    '<button type="button" class="tv-btn" id="gb-search">🔎 Search</button>' +
    '<button type="button" class="tv-btn" id="gb-options">★ Options</button>' +
    '<button type="button" class="tv-btn muted" id="gb-sort"></button>' +
    '<button type="button" class="tv-btn muted" id="gb-refresh">↻ Refresh</button>' +
    '</div>';
  banner.appendChild(bannerLogoSlot);
  banner.appendChild(bannerInfo);
  banner.appendChild(bannerRight);
  rightPane.appendChild(banner);

  var tblHeader = document.createElement('div');
  tblHeader.className = 'table-header';
  tblHeader.innerHTML =
    '<div class="col-ch">CHANNEL</div><div class="col-now">NOW PLAYING</div><div class="col-next">UP NEXT</div>';
  rightPane.appendChild(tblHeader);

  var tblViewport = document.createElement('div');
  tblViewport.className = 'table-list';
  rightPane.appendChild(tblViewport);
  workspace.appendChild(rightPane);

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(workspace);

  var totalLbl = document.getElementById('guide-total-lbl')!;
  var gbTitle = document.getElementById('gb-title')!;
  var gbGroup = document.getElementById('gb-group')!;
  var gbNow = document.getElementById('gb-now')!;
  var gbNext = document.getElementById('gb-next')!;
  var gbSort = document.getElementById('gb-sort')!;

  var syncSortLabel = () => {
    gbSort.textContent = host.storage.getSettings().sort_descending ? '↕ Z–A' : '↕ A–Z';
  };
  syncSortLabel();

  var FAV_CAT = '__FAV__';
  var selectedCatId = '';
  var filteredChannels: ChannelItem[] = [];
  var vList: VirtualList<ChannelItem> | null = null;
  var epgQueue: ChannelItem[] = [];
  var activeEpgReq = 0;

  var pumpEpgQueue = () => {
    while (activeEpgReq < 3 && epgQueue.length > 0) {
      var target = epgQueue.shift()!;
      if (!target.streamId || host.epgCache[target.streamId]) continue;
      if (!target.xtreamServer || !target.xtreamUser || !target.xtreamPass) continue;
      ((ch: ChannelItem) => {
        activeEpgReq++;
        fetchShortEpgPair(ch.xtreamServer!, ch.xtreamUser!, ch.xtreamPass!, ch.streamId)
          .then((pair) => {
            host.epgCache[ch.streamId] = pair;
            if (vList) vList.refreshVisible();
            var idx = vList ? vList.getFocusedIndex() : 0;
            if (filteredChannels[idx] && filteredChannels[idx].streamId === ch.streamId) {
              updateBanner(ch);
            }
          })
          .catch(() => {
            host.epgCache[ch.streamId] = { now: 'No information', next: '', nowTime: '', fetchedAt: Date.now() };
          })
          .then(
            () => {
              activeEpgReq--;
              pumpEpgQueue();
            },
            () => {
              activeEpgReq--;
              pumpEpgQueue();
            }
          );
      })(target);
    }
  };

  var requestEpg = (ch: ChannelItem) => {
    if (!ch.streamId || host.epgCache[ch.streamId]) return;
    if (epgQueue.indexOf(ch) === -1) {
      epgQueue.push(ch);
      pumpEpgQueue();
    }
  };

  var updateBanner = (ch: ChannelItem | null) => {
    if (!ch) {
      gbTitle.textContent = 'No channels in category';
      gbGroup.textContent = '';
      gbNow.textContent = 'Try another category or Manage Hidden Groups in Settings.';
      gbNext.textContent = '';
      bannerLogoSlot.innerHTML = '';
      bannerLogoSlot.appendChild(makeLogoElement('TV', ''));
      return;
    }
    gbTitle.textContent = ch.name;
    gbGroup.textContent = ch.category + (ch.hasCatchup ? ' • Catch-up' : '');
    bannerLogoSlot.innerHTML = '';
    bannerLogoSlot.appendChild(makeLogoElement(ch.name, ch.logo));
    var epg = ch.streamId ? host.epgCache[ch.streamId] : null;
    if (epg) {
      gbNow.textContent = (epg.nowTime ? epg.nowTime + '  •  ' : '') + epg.now;
      gbNext.textContent = epg.next ? 'Up next: ' + epg.next : 'Hold OK or press → for options';
    } else {
      gbNow.textContent = ch.streamId ? 'Loading now playing…' : ch.sourceLabel;
      gbNext.textContent = 'Hold OK or press → for options';
      requestEpg(ch);
    }
  };

  var buildCategories = (): Array<{ id: string; name: string; count: number }> => {
    var counts: Record<string, number> = {};
    var favCnt = 0;
    var visibleTotal = 0;

    for (var i = 0; i < catalog.channels.length; i++) {
      var ch = catalog.channels[i];
      if (host.storage.isGroupHidden(ch.category)) continue;
      visibleTotal++;
      if (host.storage.isFavourite(ch.name)) favCnt++;
      if (ch.primaryCatId) {
        counts[ch.primaryCatId] = (counts[ch.primaryCatId] || 0) + 1;
      }
    }
    totalLbl.textContent = String(visibleTotal);

    var list: Array<{ id: string; name: string; count: number }> = [
      { id: FAV_CAT, name: '★  Favourites', count: favCnt },
      { id: '', name: 'All channels', count: visibleTotal }
    ];
    for (var c = 0; c < catalog.categories.length; c++) {
      var cat = catalog.categories[c];
      if (host.storage.isGroupHidden(cat.name)) continue;
      var cnt = counts[cat.id] || 0;
      if (cnt > 0) list.push({ id: cat.id, name: cat.name, count: cnt });
    }
    return list;
  };

  var renderCategories = () => {
    var entries = buildCategories();
    catListEl.innerHTML = '';
    for (var i = 0; i < entries.length; i++) {
      ((entry: { id: string; name: string; count: number }, idx: number) => {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cat-row' + (entry.id === selectedCatId ? ' active' : '');
        btn.innerHTML =
          '<span class="cat-row-label">' +
          escapeHtml(entry.name) +
          '</span><span class="cat-row-count">' +
          entry.count +
          '</span>';
        attachLongPressOk(
          btn,
          () => {
            selectedCatId = entry.id;
            renderCategories();
            applyFilter(true);
          },
          () => {
            if (!entry.id || entry.id === FAV_CAT) return;
            showConfirm(
              '👁',
              'Hide Category?',
              'Hide "' + entry.name + '" from TV Guide? You can unhide it anytime under Settings -> Manage Hidden Groups.',
              'Hide Group',
              'Cancel'
            ).then((ok) => {
              if (ok) {
                host.storage.setGroupHidden(entry.name, true);
                if (selectedCatId === entry.id) selectedCatId = '';
                renderCategories();
                applyFilter(false);
              }
            });
          }
        );
        btn.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
            host.focusNavRail();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            if (vList && filteredChannels.length > 0) {
              vList.focusIndex(vList.getFocusedIndex(), true);
            } else {
              focusElement(document.getElementById('gb-search'));
            }
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (idx > 0) {
              var prevCat = catListEl.children[idx - 1] as HTMLElement;
              focusElement(prevCat);
              prevCat.scrollIntoView({ block: 'nearest' });
            }
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (idx < entries.length - 1) {
              var nextCat = catListEl.children[idx + 1] as HTMLElement;
              focusElement(nextCat);
              nextCat.scrollIntoView({ block: 'nearest' });
            }
          }
        });
        catListEl.appendChild(btn);
      })(entries[i], i);
    }
  };

  var focusActiveCategory = () => {
    var activeBtn = (catListEl.querySelector('.cat-row.active') || catListEl.firstElementChild) as HTMLElement | null;
    focusElement(activeBtn);
  };

  var applyFilter = (focusChannels: boolean) => {
    var desc = !!host.storage.getSettings().sort_descending;
    filteredChannels = [];
    for (var i = 0; i < catalog.channels.length; i++) {
      var ch = catalog.channels[i];
      if (host.storage.isGroupHidden(ch.category)) continue;
      if (selectedCatId === FAV_CAT) {
        if (!host.storage.isFavourite(ch.name)) continue;
      } else if (selectedCatId && ch.primaryCatId !== selectedCatId) {
        continue;
      }
      filteredChannels.push(ch);
    }

    filteredChannels.sort((a, b) => {
      var cmp = compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
      return desc ? -cmp : cmp;
    });

    var startIdx = 0;
    for (var k = 0; k < filteredChannels.length; k++) {
      if (
        (host.lastPlayingUrl && filteredChannels[k].url === host.lastPlayingUrl) ||
        (host.lastPlayingName && filteredChannels[k].name === host.lastPlayingName)
      ) {
        startIdx = k;
        break;
      }
    }

    if (!vList) {
      vList = new VirtualList<ChannelItem>({
        container: tblViewport,
        items: filteredChannels,
        rowHeight: window.innerWidth >= 1400 ? 88 : 66,
        initialIndex: startIdx,
        renderRow: (ch, _idx, el) => {
          var isPlaying =
            (host.lastPlayingUrl && ch.url === host.lastPlayingUrl) ||
            (host.lastPlayingName && ch.name === host.lastPlayingName);
          var isFav = host.storage.isFavourite(ch.name);
          el.className = 'ch-row' + (isPlaying ? ' playing' : '');
          el.innerHTML = '';

          var colCh = document.createElement('div');
          colCh.className = 'col-ch';
          colCh.appendChild(makeLogoElement(ch.name, ch.logo, true));
          var nm = document.createElement('div');
          nm.className = 'ch-name-text' + (isPlaying ? ' playing' : '');
          nm.textContent = (isPlaying ? '▶ ' : '') + ch.name + (isFav ? '  ★' : '');
          colCh.appendChild(nm);
          el.appendChild(colCh);

          var epg = ch.streamId ? host.epgCache[ch.streamId] : null;
          var colNow = document.createElement('div');
          colNow.className = 'col-now';
          colNow.textContent = epg ? epg.now : ch.streamId ? 'Loading…' : ch.category;
          el.appendChild(colNow);

          var colNext = document.createElement('div');
          colNext.className = 'col-next';
          colNext.textContent = epg ? epg.next : '';
          el.appendChild(colNext);

          if (!epg && ch.streamId) requestEpg(ch);
        },
        onFocusIndex: (ch) => updateBanner(ch),
        onSelect: (ch, idx) => {
          host.playSession({
            title: ch.name,
            url: ch.url,
            subtitle: ch.category,
            streamId: ch.streamId,
            channelList: filteredChannels.map((c) => ({
              name: c.name,
              url: c.url,
              streamId: c.streamId,
              subtitle: c.category
            })),
            channelIndex: idx,
            backSection: 'GUIDE'
          });
        },
        onLongPress: (ch, idx) => {
          openChannelOptionsDialog(
            host,
            ch,
            () => {
              renderCategories();
              applyFilter(false);
            },
            filteredChannels,
            idx
          );
        },
        onRight: (ch, idx) => {
          openChannelOptionsDialog(
            host,
            ch,
            () => {
              renderCategories();
              applyFilter(false);
            },
            filteredChannels,
            idx
          );
        },
        onLeft: () => focusActiveCategory(),
        onTop: () => focusElement(document.getElementById('gb-options'))
      });
    } else {
      vList.setItems(filteredChannels, startIdx);
    }

    updateBanner(filteredChannels[startIdx] || null);
    if (focusChannels && filteredChannels.length > 0 && vList) {
      vList.focusIndex(startIdx, true);
    }
  };

  document.getElementById('gb-search')!.addEventListener('click', () => host.navigate('SEARCH'));
  document.getElementById('gb-options')!.addEventListener('click', () => {
    var idx = vList ? vList.getFocusedIndex() : 0;
    var target = filteredChannels[idx];
    if (!target) {
      showToast('Select a channel first');
      return;
    }
    openChannelOptionsDialog(
      host,
      target,
      () => {
        renderCategories();
        applyFilter(false);
      },
      filteredChannels,
      idx
    );
  });
  document.getElementById('gb-sort')!.addEventListener('click', () => {
    host.storage.updateSettings({ sort_descending: !host.storage.getSettings().sort_descending });
    syncSortLabel();
    applyFilter(false);
  });
  document.getElementById('gb-refresh')!.addEventListener('click', () => {
    renderTvGuideScreen(host, true);
  });
  wireBannerButtons(
    bannerRight,
    focusActiveCategory,
    () => {
      if (vList && filteredChannels.length > 0) vList.focusIndex(vList.getFocusedIndex(), true);
    }
  );

  renderCategories();
  applyFilter(true);
}

export async function renderFreeTvScreen(host: BrowseHost, forceRefresh?: boolean): Promise<void> {
  host.contentEl.innerHTML =
    '<div class="page-scroll" id="free-tv-loading"><div class="page-heading">Free TV</div><div class="page-subtitle" style="margin-top:10px;">Loading US & Canadian public channels…</div></div>';
  var loadingSentinel = document.getElementById('free-tv-loading');

  var data: FreeTvCatalog;
  try {
    data = await loadFreeTvCatalog(host.storage, !!forceRefresh);
    host.setFreeCatalog(data);
    if (loadingSentinel && !host.contentEl.contains(loadingSentinel)) return;
  } catch (err) {
    if (loadingSentinel && !host.contentEl.contains(loadingSentinel)) return;
    host.contentEl.innerHTML =
      '<div class="page-scroll"><div class="page-heading">Could Not Load Free TV</div>' +
      '<div class="page-subtitle text-red" style="margin:10px 0 16px 0;">' +
      escapeHtml(err instanceof Error ? err.message : String(err)) +
      '</div><button type="button" class="tv-btn primary" id="retry-free">↻ Retry</button></div>';
    var retryBtn = document.getElementById('retry-free') as HTMLElement;
    retryBtn.addEventListener('click', () => renderFreeTvScreen(host, true));
    focusElement(retryBtn);
    return;
  }

  var workspace = document.createElement('div');
  workspace.className = 'guide-workspace';

  var catPane = document.createElement('div');
  catPane.className = 'cat-pane';
  catPane.innerHTML =
    '<div class="cat-header"><span class="cat-header-title">FREE TV</span><span class="cat-row-count">' +
    data.channels.length +
    '</span></div><div class="cat-list" id="free-cat-list"></div>';
  workspace.appendChild(catPane);

  var rightPane = document.createElement('div');
  rightPane.className = 'guide-content';

  var banner = document.createElement('div');
  banner.className = 'guide-banner';
  var bannerLogo = document.createElement('div');
  var bannerInfo = document.createElement('div');
  bannerInfo.className = 'guide-banner-info';
  bannerInfo.innerHTML =
    '<div class="guide-banner-title-row"><div class="guide-banner-title" id="fb-title">Select a channel</div>' +
    '<span class="group-pill" id="fb-source"></span></div>' +
    '<div class="guide-banner-now" id="fb-health">Press OK to play • Hold OK or → for Options</div>' +
    '<div class="guide-banner-next" id="fb-status"></div>';

  var bannerRight = document.createElement('div');
  bannerRight.className = 'guide-banner-right';
  bannerRight.innerHTML =
    '<div class="guide-btn-row" style="margin-bottom:8px;">' +
    '<button type="button" class="tv-btn" id="fb-sort"></button>' +
    '<button type="button" class="tv-btn" id="fb-hide-inactive">Hide Inactive: ON</button>' +
    '<button type="button" class="tv-btn" id="fb-check-health">↻ Health</button>' +
    '</div>' +
    '<div class="guide-btn-row">' +
    '<button type="button" class="tv-btn" id="fb-options">★ Options</button>' +
    '<button type="button" class="tv-btn muted" id="fb-reload">↻ Reload iptv-org</button>' +
    '<button type="button" class="tv-btn muted" id="fb-demo">▶ Demo Streams</button>' +
    '</div>';

  banner.appendChild(bannerLogo);
  banner.appendChild(bannerInfo);
  banner.appendChild(bannerRight);
  rightPane.appendChild(banner);

  var colHeader = document.createElement('div');
  colHeader.className = 'table-header';
  colHeader.innerHTML =
    '<div class="col-ch">CHANNEL</div><div class="col-now">SOURCE / CATEGORY</div><div class="col-health">HEALTH</div>';
  rightPane.appendChild(colHeader);

  var listEl = document.createElement('div');
  listEl.className = 'table-list';
  rightPane.appendChild(listEl);
  workspace.appendChild(rightPane);

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(workspace);

  var catHeaderTitle = catPane.querySelector('.cat-header-title') as HTMLElement | null;
  var catListEl = document.getElementById('free-cat-list')!;
  var fbTitle = document.getElementById('fb-title')!;
  var fbSource = document.getElementById('fb-source')!;
  var fbHealth = document.getElementById('fb-health')!;
  var fbStatus = document.getElementById('fb-status')!;
  var fbSort = document.getElementById('fb-sort')!;
  var fbHideBtn = document.getElementById('fb-hide-inactive')!;

  var FAV_CAT = '__FAV__';
  var BACK_CAT = '__BACK_COUNTRIES__';
  var LANG_ALL_CAT = '__LANG_ALL__';
  var LANG_PREFIX = '__LANG__:';
  var isDrillableCountryCat = (cid: string): boolean => {
    if (!cid || cid === FAV_CAT || cid === 'classic_tv_games' || cid.indexOf('genre_') === 0) return false;
    var langList = data.catLangCounts ? data.catLangCounts[cid] : null;
    return !!(langList && langList.length > 1);
  };
  var freeInitSettings = host.storage.getSettings();
  var selectedCat = freeInitSettings.free_selected_category || 'iptvorg_ca';
  var catValid = selectedCat === FAV_CAT || selectedCat === '';
  if (!catValid) {
    for (var cv = 0; cv < data.categories.length; cv++) {
      if (data.categories[cv].id === selectedCat) {
        catValid = true;
        break;
      }
    }
  }
  if (!catValid) selectedCat = 'iptvorg_ca';
  var submenuParent = freeInitSettings.free_submenu_parent || '';
  var selectedLang = freeInitSettings.free_selected_language || '';
  if (!submenuParent || submenuParent !== selectedCat || !isDrillableCountryCat(submenuParent)) {
    submenuParent = '';
    selectedLang = '';
  } else if (selectedLang && data.catLangCounts && data.catLangCounts[submenuParent]) {
    var langFound = false;
    var pLangs = data.catLangCounts[submenuParent];
    for (var lf = 0; lf < pLangs.length; lf++) {
      if (pLangs[lf].lang === selectedLang) {
        langFound = true;
        break;
      }
    }
    if (!langFound) selectedLang = '';
  }
  var hideInactive = true;
  var filtered: ChannelItem[] = [];
  var vList: VirtualList<ChannelItem> | null = null;
  var probeQueue: string[] = [];
  var activeProbes = 0;

  var syncSortBtn = () => {
    fbSort.textContent = host.storage.getSettings().sort_descending ? '↕ Z–A' : '↕ A–Z';
  };
  syncSortBtn();

  var pumpProbes = () => {
    if (!host.contentEl.contains(workspace)) return;
    while (activeProbes < 3 && probeQueue.length > 0) {
      var u = probeQueue.shift()!;
      if (typeof host.streamHealth[u] === 'number') continue;
      ((url: string) => {
        activeProbes++;
        probeStreamHealth(url, 4200)
          .then((ok) => {
            host.streamHealth[url] = ok ? 1 : -1;
            if (host.contentEl.contains(workspace)) applyFilter(false);
          })
          .then(
            () => {
              activeProbes--;
              pumpProbes();
            },
            () => {
              activeProbes--;
              pumpProbes();
            }
          );
      })(u);
    }
  };

  var queueCategoryHealth = (limit: number) => {
    probeQueue = [];
    for (var i = 0; i < filtered.length && probeQueue.length < limit; i++) {
      var u = filtered[i].url;
      if (typeof host.streamHealth[u] !== 'number') {
        probeQueue.push(u);
      }
    }
    pumpProbes();
  };

  var updateBanner = (ch: ChannelItem | null) => {
    if (!ch) {
      fbTitle.textContent = 'No active channels in this view';
      fbSource.textContent = '';
      fbHealth.textContent = 'Try another category or turn Hide Inactive OFF.';
      fbHealth.className = 'guide-banner-now text-muted';
      bannerLogo.innerHTML = '';
      bannerLogo.appendChild(makeLogoElement('TV', ''));
      return;
    }
    fbTitle.textContent = ch.name;
    fbSource.textContent = ch.sourceLabel;
    bannerLogo.innerHTML = '';
    bannerLogo.appendChild(makeLogoElement(ch.name, ch.logo));
    var h = host.streamHealth[ch.url];
    if (h > 0) {
      fbHealth.textContent = '● LIVE — Stream active';
      fbHealth.className = 'guide-banner-now text-green';
    } else if (h < 0) {
      fbHealth.textContent = '✕ OFFLINE — Hold OK or → to re-check';
      fbHealth.className = 'guide-banner-now text-red';
    } else {
      fbHealth.textContent = 'OK: Play • Hold OK / →: Options';
      fbHealth.className = 'guide-banner-now text-muted';
    }
  };

  var renderCategories = (focusEntryId?: string) => {
    var entries: Array<{ id: string; name: string; count: number; drill?: boolean; isBack?: boolean }> = [];
    if (!submenuParent) {
      if (catHeaderTitle) catHeaderTitle.textContent = 'FREE TV';
      var favCnt = 0;
      for (var i = 0; i < data.channels.length; i++) {
        if (host.storage.isFavourite(data.channels[i].name)) favCnt++;
      }
      entries.push({ id: FAV_CAT, name: '★  Favourites', count: favCnt });
      entries.push({ id: '', name: 'All Free Channels', count: data.channels.length });
      for (var ci = 0; ci < data.categories.length; ci++) {
        var cat = data.categories[ci];
        entries.push({
          id: cat.id,
          name: cat.name,
          count: data.catCounts[cat.id] || 0,
          drill: isDrillableCountryCat(cat.id)
        });
      }
    } else {
      var parentName = 'Country';
      for (var pi = 0; pi < data.categories.length; pi++) {
        if (data.categories[pi].id === submenuParent) {
          parentName = data.categories[pi].name;
          break;
        }
      }
      if (catHeaderTitle) catHeaderTitle.textContent = parentName.toUpperCase();
      entries.push({ id: BACK_CAT, name: '←  Back to Countries', count: -1, isBack: true });
      entries.push({ id: LANG_ALL_CAT, name: 'All Languages', count: data.catCounts[submenuParent] || 0 });
      var langItems = (data.catLangCounts && data.catLangCounts[submenuParent]) || [];
      for (var li = 0; li < langItems.length; li++) {
        entries.push({
          id: LANG_PREFIX + langItems[li].lang,
          name: langItems[li].lang,
          count: langItems[li].count
        });
      }
    }

    catListEl.innerHTML = '';
    var focusTargetEl: HTMLElement | null = null;
    for (var ei = 0; ei < entries.length; ei++) {
      ((entry: (typeof entries)[0], idx: number) => {
        var isActive = false;
        if (!entry.isBack) {
          if (submenuParent) {
            isActive = entry.id === LANG_ALL_CAT ? !selectedLang : entry.id === LANG_PREFIX + selectedLang;
          } else {
            isActive = entry.id === selectedCat;
          }
        }
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cat-row' + (isActive ? ' active' : '');
        if (entry.isBack) {
          btn.setAttribute('data-free-submenu-back', '1');
        }
        var countText = entry.count < 0 ? '' : (entry.drill ? '› ' : '') + entry.count;
        btn.innerHTML =
          '<span class="cat-row-label"' +
          (entry.isBack ? ' style="color:#f5f7fa;font-weight:700;"' : '') +
          '>' +
          escapeHtml(entry.name) +
          '</span><span class="cat-row-count">' +
          escapeHtml(countText) +
          '</span>';
        if (focusEntryId !== undefined && entry.id === focusEntryId) {
          focusTargetEl = btn;
        }
        btn.addEventListener('click', () => {
          if (!submenuParent) {
            if (entry.drill) {
              submenuParent = entry.id;
              selectedCat = entry.id;
              selectedLang = '';
              host.storage.updateSettings({
                free_selected_category: selectedCat,
                free_selected_language: '',
                free_submenu_parent: submenuParent
              });
              renderCategories(LANG_ALL_CAT);
              applyFilter(false);
              queueCategoryHealth(40);
              return;
            }
            submenuParent = '';
            selectedCat = entry.id;
            selectedLang = '';
            host.storage.updateSettings({
              free_selected_category: selectedCat,
              free_selected_language: '',
              free_submenu_parent: ''
            });
            renderCategories();
            applyFilter(true);
            queueCategoryHealth(40);
            return;
          }
          if (entry.isBack) {
            var prevParent = submenuParent;
            submenuParent = '';
            selectedLang = '';
            host.storage.updateSettings({
              free_selected_category: selectedCat,
              free_selected_language: '',
              free_submenu_parent: ''
            });
            renderCategories(prevParent);
            applyFilter(false);
            queueCategoryHealth(40);
            return;
          }
          selectedLang = entry.id === LANG_ALL_CAT ? '' : entry.id.slice(LANG_PREFIX.length);
          host.storage.updateSettings({ free_selected_language: selectedLang });
          renderCategories();
          applyFilter(true);
          queueCategoryHealth(40);
        });
        btn.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
            host.focusNavRail();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            if (vList && filtered.length > 0) {
              vList.focusIndex(vList.getFocusedIndex(), true);
            } else {
              focusElement(document.getElementById('fb-sort'));
            }
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (idx > 0) {
              var prevCat = catListEl.children[idx - 1] as HTMLElement;
              focusElement(prevCat);
              prevCat.scrollIntoView({ block: 'nearest' });
            }
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (idx < entries.length - 1) {
              var nextCat = catListEl.children[idx + 1] as HTMLElement;
              focusElement(nextCat);
              nextCat.scrollIntoView({ block: 'nearest' });
            }
          }
        });
        catListEl.appendChild(btn);
      })(entries[ei], ei);
    }
    if (focusTargetEl) {
      focusElement(focusTargetEl);
      (focusTargetEl as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  };

  var openFreeOptions = (ch: ChannelItem, idx: number) => {
    var isFav = host.storage.isFavourite(ch.name);
    var versions = host.getVersions(ch.name, ch.url);
    var curFast = !!host.storage.getSettings().include_fast_free_sources;
    showMenu('★', ch.name, [
      { label: isFav ? '☆  Remove from My List' : '★  Add to My List' },
      { label: '▶  Play ' + ch.name },
      { label: '⇄  Other Versions (' + versions.length + ')' },
      { label: '↻  Re-check Stream Health' },
      { label: '⚡  Free Sources: ' + (curFast ? 'All Open + FAST' : 'Public / FTA Only') }
    ]).then((choice) => {
      if (choice === 0) {
        host.storage.setFavourite(
          ch.name,
          ch.url,
          { logoUrl: ch.logo, streamId: '', sourceLabel: ch.sourceLabel },
          !isFav
        );
        renderCategories();
        applyFilter(false);
        showToast(isFav ? 'Removed from My List' : 'Added to My List ★');
      } else if (choice === 1) {
        host.playSession({
          title: ch.name,
          url: ch.url,
          subtitle: ch.sourceLabel,
          channelList: filtered.map((c) => ({ name: c.name, url: c.url, subtitle: c.sourceLabel })),
          channelIndex: idx,
          backSection: 'FREE TV'
        });
      } else if (choice === 2) {
        if (versions.length === 0) {
          showToast('No other versions found');
          return;
        }
        showMenu(
          '⇄',
          'Other Versions',
          versions.map((v) => ({ label: v.name, badge: v.sourceLabel }))
        ).then((vi) => {
          if (vi !== null && versions[vi]) {
            host.playSession({
              title: versions[vi].name,
              url: versions[vi].url,
              subtitle: versions[vi].sourceLabel,
              backSection: 'FREE TV'
            });
          }
        });
      } else if (choice === 3) {
        delete host.streamHealth[ch.url];
        probeStreamHealth(ch.url, 4500).then((ok) => {
          host.streamHealth[ch.url] = ok ? 1 : -1;
          applyFilter(false);
        });
      } else if (choice === 4) {
        showFreeStreamsNoticeDialog(curFast, false).then((picked) => {
          if (picked !== null) {
            host.storage.updateSettings({
              include_fast_free_sources: picked,
              free_streams_notice_accepted: true
            });
            showToast(picked ? 'Free TV: All Open + FAST enabled' : 'Free TV: Public / FTA only');
            renderFreeTvScreen(host, true);
          }
        });
      }
    });
  };

  var applyFilter = (focusChannels: boolean) => {
    var listHadFocus = !!(vList && listEl.contains(document.activeElement));
    var prevFocusedUrl = '';
    if (vList && !focusChannels && filtered[vList.getFocusedIndex()]) {
      prevFocusedUrl = filtered[vList.getFocusedIndex()].url;
    } else if (focusChannels && host.lastPlayingUrl) {
      prevFocusedUrl = host.lastPlayingUrl;
    }

    var desc = !!host.storage.getSettings().sort_descending;
    filtered = [];
    var offline = 0;
    var live = 0;
    for (var i = 0; i < data.channels.length; i++) {
      var ch = data.channels[i];
      var match = false;
      if (selectedCat === FAV_CAT) match = host.storage.isFavourite(ch.name);
      else if (!selectedCat) match = true;
      else {
        var mem = data.catMembership[ch.url];
        match = ch.primaryCatId === selectedCat || (mem ? mem.indexOf(selectedCat) !== -1 : false);
        if (match && selectedLang) {
          var langs = data.channelLangs ? data.channelLangs[ch.url] : null;
          if (!langs || langs.length === 0) {
            match = selectedLang === 'Other / Unspecified';
          } else {
            match = langs.indexOf(selectedLang) !== -1;
          }
        }
      }
      if (!match) continue;
      var h = host.streamHealth[ch.url];
      if (h < 0) {
        offline++;
        if (hideInactive) continue;
      } else if (h > 0) {
        live++;
      }
      filtered.push(ch);
    }

    filtered.sort((a, b) => {
      var cmp = compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
      return desc ? -cmp : cmp;
    });

    var targetIdx = 0;
    if (prevFocusedUrl && filtered.length > 0) {
      var urlMatchIdx = -1;
      for (var fi = 0; fi < filtered.length; fi++) {
        if (filtered[fi].url === prevFocusedUrl) {
          urlMatchIdx = fi;
          break;
        }
      }
      if (urlMatchIdx >= 0) {
        targetIdx = urlMatchIdx;
      } else if (!focusChannels && vList) {
        targetIdx = Math.min(vList.getFocusedIndex(), filtered.length - 1);
      }
    } else if (!focusChannels && vList && filtered.length > 0) {
      targetIdx = Math.min(vList.getFocusedIndex(), filtered.length - 1);
    }

    fbStatus.textContent =
      filtered.length +
      ' shown • ' +
      live +
      ' live • ' +
      offline +
      (hideInactive ? ' offline hidden' : ' offline') +
      (selectedLang ? ' • ' + selectedLang : '') +
      ' • ' +
      (host.storage.getSettings().include_fast_free_sources ? 'Open + FAST' : 'Public/FTA Only');

    if (!vList) {
      vList = new VirtualList<ChannelItem>({
        container: listEl,
        items: filtered,
        rowHeight: window.innerWidth >= 1400 ? 88 : 66,
        initialIndex: targetIdx,
        renderRow: (ch, _idx, el) => {
          var h = host.streamHealth[ch.url];
          var isFav = host.storage.isFavourite(ch.name);
          var isPlaying =
            (host.lastPlayingUrl && ch.url === host.lastPlayingUrl) ||
            (host.lastPlayingName && ch.name === host.lastPlayingName);
          el.className = 'ch-row' + (isPlaying ? ' playing' : '');
          el.innerHTML = '';

          var colCh = document.createElement('div');
          colCh.className = 'col-ch';
          colCh.appendChild(makeLogoElement(ch.name, ch.logo, true));
          var nm = document.createElement('div');
          nm.className =
            'ch-name-text' + (h < 0 ? ' offline' : isPlaying ? ' playing' : '');
          nm.textContent = (isPlaying ? '▶ ' : '') + ch.name + (isFav ? '  ★' : '');
          colCh.appendChild(nm);
          el.appendChild(colCh);

          var colSrc = document.createElement('div');
          colSrc.className = 'col-now text-muted';
          colSrc.textContent = ch.sourceLabel;
          el.appendChild(colSrc);

          var colH = document.createElement('div');
          colH.className =
            'col-health ' + (h > 0 ? 'text-green' : h < 0 ? 'text-red' : 'text-muted');
          colH.textContent = h > 0 ? '● LIVE' : h < 0 ? '✕ OFFLINE' : 'Unchecked';
          el.appendChild(colH);
        },
        onFocusIndex: (ch) => updateBanner(ch),
        onSelect: (ch, idx) => {
          if (host.streamHealth[ch.url] < 0) {
            showToast('Stream appears offline (Hold OK -> Play Anyway)');
            return;
          }
          host.playSession({
            title: ch.name,
            url: ch.url,
            subtitle: ch.sourceLabel,
            channelList: filtered.map((c) => ({ name: c.name, url: c.url, subtitle: c.sourceLabel })),
            channelIndex: idx,
            backSection: 'FREE TV'
          });
        },
        onLongPress: (ch, idx) => openFreeOptions(ch, idx),
        onRight: (ch, idx) => openFreeOptions(ch, idx),
        onLeft: () => {
          var activeBtn = (catListEl.querySelector('.cat-row.active') || catListEl.firstElementChild) as HTMLElement | null;
          focusElement(activeBtn);
        },
        onTop: () => focusElement(document.getElementById('fb-options'))
      });
    } else {
      vList.setItems(filtered, targetIdx, focusChannels || listHadFocus);
    }

    updateBanner(filtered[vList ? vList.getFocusedIndex() : 0] || null);
    if (focusChannels || listHadFocus) {
      if (filtered.length > 0 && vList) {
        vList.focusIndex(targetIdx, true);
      } else {
        var fallbackEl = (catListEl.querySelector('.cat-row.active') ||
          catListEl.firstElementChild ||
          fbHideBtn) as HTMLElement | null;
        focusElement(fallbackEl);
      }
    }
  };

  fbHideBtn.addEventListener('click', () => {
    hideInactive = !hideInactive;
    fbHideBtn.textContent = 'Hide Inactive: ' + (hideInactive ? 'ON' : 'OFF');
    applyFilter(false);
  });
  document.getElementById('fb-check-health')!.addEventListener('click', () => {
    for (var i = 0; i < filtered.length; i++) delete host.streamHealth[filtered[i].url];
    applyFilter(false);
    queueCategoryHealth(60);
  });
  fbSort.addEventListener('click', () => {
    host.storage.updateSettings({ sort_descending: !host.storage.getSettings().sort_descending });
    syncSortBtn();
    applyFilter(false);
  });
  document.getElementById('fb-options')!.addEventListener('click', () => {
    var idx = vList ? vList.getFocusedIndex() : 0;
    if (filtered[idx]) openFreeOptions(filtered[idx], idx);
  });
  document.getElementById('fb-reload')!.addEventListener('click', () => renderFreeTvScreen(host, true));
  document.getElementById('fb-demo')!.addEventListener('click', () => {
    showMenu(
      '▶',
      'Demo Test Streams',
      DEMO_CHANNELS.map((d) => ({ label: d.name, badge: 'PLAY' }))
    ).then((idx) => {
      if (idx !== null && DEMO_CHANNELS[idx]) {
        host.playSession({
          title: DEMO_CHANNELS[idx].name,
          url: DEMO_CHANNELS[idx].url,
          subtitle: DEMO_CHANNELS[idx].subtitle,
          backSection: 'FREE TV'
        });
      }
    });
  });

  wireBannerButtons(
    bannerRight,
    () => {
      var activeBtn = (catListEl.querySelector('.cat-row.active') || catListEl.firstElementChild) as HTMLElement | null;
      focusElement(activeBtn);
    },
    () => {
      if (vList && filtered.length > 0) vList.focusIndex(vList.getFocusedIndex(), true);
    }
  );

  renderCategories();
  applyFilter(true);
  queueCategoryHealth(30);
}

export function playVodWithResumeCheck(
  host: BrowseHost,
  title: string,
  url: string,
  subtitle: string,
  backSection: PlayerBackTarget,
  seriesMeta?: PlayerSession['seriesNextEpisode'],
  expectedDurMs?: number
): void {
  var prog = host.storage.getVodProgress(url);
  if (host.storage.hasResumePoint(prog)) {
    var stamp = formatDurationMs(prog!.pos);
    showResumeDialog(
      '▶',
      title,
      'You watched up to ' + stamp + '. Would you like to resume or start over?',
      '▶  Resume (' + stamp + ')',
      '⟲  Start Over'
    ).then((choice) => {
      if (!choice) return;
      host.playSession({
        title: title,
        url: url,
        subtitle: subtitle,
        isVod: true,
        resumePosMs: choice === 'resume' ? prog!.pos : 0,
        expectedDurMs: expectedDurMs,
        backSection: backSection,
        seriesNextEpisode: seriesMeta
      });
    });
  } else {
    host.playSession({
      title: title,
      url: url,
      subtitle: subtitle,
      isVod: true,
      resumePosMs: 0,
      expectedDurMs: expectedDurMs,
      backSection: backSection,
      seriesNextEpisode: seriesMeta
    });
  }
}

export async function renderVodCatalogScreen(
  host: BrowseHost,
  series: boolean,
  forceRefresh?: boolean
): Promise<void> {
  var section: PlayerBackTarget = series ? 'SERIES' : 'MOVIES';

  if (!hasVodSources(host.storage)) {
    host.contentEl.innerHTML =
      '<div class="page-scroll">' +
      '<div class="page-section-tag">' +
      section +
      '</div><div class="page-heading">IPTV Source Required</div>' +
      '<div class="page-subtitle" style="margin:10px 0 18px 0;">Connect an Xtream Codes account or M3U playlist in Sources to browse ' +
      (series ? 'TV shows' : 'movies') +
      '.</div>' +
      '<button type="button" class="tv-btn primary" id="vod-add-src">+ Open Sources</button></div>';
    var btn = document.getElementById('vod-add-src') as HTMLElement;
    btn.addEventListener('click', () => host.navigate('PROVIDER'));
    focusElement(btn);
    return;
  }

  host.contentEl.innerHTML =
    '<div class="page-scroll" id="vod-loading-sentinel"><div class="page-heading">' +
    (series ? 'TV Shows' : 'Movies') +
    '</div><div class="page-subtitle" style="margin-top:10px;">Loading provider catalogue…</div></div>';
  var loadingSentinel = document.getElementById('vod-loading-sentinel');

  var catalog: VodCatalog;
  try {
    catalog = await fetchCombinedVodCatalog(host.storage, series, !!forceRefresh);
    if (loadingSentinel && !host.contentEl.contains(loadingSentinel)) return;
  } catch (err) {
    if (loadingSentinel && !host.contentEl.contains(loadingSentinel)) return;
    host.contentEl.innerHTML =
      '<div class="page-scroll"><div class="page-heading">Could Not Load Catalogue</div>' +
      '<div class="page-subtitle text-red" style="margin:10px 0 16px 0;">' +
      escapeHtml(err instanceof Error ? err.message : String(err)) +
      '</div><button type="button" class="tv-btn primary" id="vod-retry">↻ Retry</button></div>';
    var rBtn = document.getElementById('vod-retry') as HTMLElement;
    rBtn.addEventListener('click', () => renderVodCatalogScreen(host, series, true));
    focusElement(rBtn);
    return;
  }

  if (catalog.items.length === 0) {
    host.contentEl.innerHTML =
      '<div class="page-scroll">' +
      '<div class="page-section-tag">' +
      section +
      '</div><div class="page-heading">No ' +
      (series ? 'TV Shows' : 'Movies') +
      ' Found</div>' +
      '<div class="page-subtitle" style="margin:10px 0 18px 0;">Your active playlist returned no ' +
      (series
        ? 'series entries (Xtream series or M3U /series/ & SxxExx episodes).'
        : 'movie VOD entries.') +
      '</div><div class="inline-btn-group">' +
      '<button type="button" class="tv-btn primary" id="vod-empty-refresh">↻ Refresh</button>' +
      '<button type="button" class="tv-btn" id="vod-empty-src">⊞ Sources</button>' +
      '</div></div>';
    var erBtn = document.getElementById('vod-empty-refresh') as HTMLElement;
    var esBtn = document.getElementById('vod-empty-src') as HTMLElement;
    erBtn.addEventListener('click', () => renderVodCatalogScreen(host, series, true));
    esBtn.addEventListener('click', () => host.navigate('PROVIDER'));
    focusElement(erBtn);
    return;
  }

  var settings = host.storage.getSettings();
  var catNames: Record<string, string> = {};
  for (var ci = 0; ci < catalog.categories.length; ci++) {
    catNames[catalog.categories[ci].id] = catalog.categories[ci].name;
  }

  var allEntries = buildVodSortEntries(catalog.items, catNames, series, settings);
  var catCounts: Record<string, number> = {};
  var favCnt = 0;
  for (var ei = 0; ei < allEntries.length; ei++) {
    var ent = allEntries[ei];
    if (host.storage.isFavourite(ent.item.name)) favCnt++;
    if (ent.item.category) catCounts[ent.item.category] = (catCounts[ent.item.category] || 0) + 1;
  }

  var catEntries: Array<{ id: string; name: string; count: number }> = [
    { id: '', name: series ? 'All TV Shows' : 'All Movies', count: allEntries.length },
    { id: '__FAV__', name: '★  My List', count: favCnt }
  ];
  for (var cIdx = 0; cIdx < catalog.categories.length; cIdx++) {
    var cat = catalog.categories[cIdx];
    var cnt = catCounts[cat.id] || 0;
    if (cnt > 0) {
      catEntries.push({ id: cat.id, name: cat.name, count: cnt });
    }
  }

  var currentSort: VodSortMode = host.storage.getVodSortMode(series);
  var currentCat = (series ? settings.series_selected_cat : settings.movies_selected_cat) || '';
  if (currentCat && !catEntries.some((c) => c.id === currentCat)) {
    currentCat = '';
  }

  var workspace = document.createElement('div');
  workspace.className = 'guide-workspace';

  var catPane = document.createElement('div');
  catPane.className = 'cat-pane';
  var catHeader = document.createElement('div');
  catHeader.className = 'cat-header';
  catHeader.innerHTML =
    '<span class="cat-header-title">' +
    (series ? 'SHOW CATEGORIES' : 'MOVIE CATEGORIES') +
    '</span><span class="cat-row-count">' +
    allEntries.length +
    '</span>';
  var catListEl = document.createElement('div');
  catListEl.className = 'cat-list';
  catPane.appendChild(catHeader);
  catPane.appendChild(catListEl);
  workspace.appendChild(catPane);

  var root = document.createElement('div');
  root.className = 'guide-content';
  root.style.padding = '22px 28px';
  workspace.appendChild(root);

  var header = document.createElement('div');
  header.className = 'page-header';
  header.style.marginBottom = '12px';
  header.innerHTML =
    '<div><div class="page-section-tag">' +
    section +
    '</div><div class="page-heading">' +
    (series ? 'TV Shows' : 'Movies') +
    '</div><div class="page-subtitle" id="vod-sub"></div></div>' +
    '<div class="guide-btn-row">' +
    '<button type="button" class="tv-btn" id="vod-sort-btn"></button>' +
    '<button type="button" class="tv-btn muted" id="vod-reload">↻ Refresh</button>' +
    '</div>';
  root.appendChild(header);

  var quickRow = document.createElement('div');
  quickRow.className = 'controls-row';
  var quickSpecs = VOD_SORT_OPTIONS.slice(0, 6);
  for (var qi = 0; qi < quickSpecs.length; qi++) {
    var qBtn = document.createElement('button');
    qBtn.type = 'button';
    qBtn.className = 'tv-btn';
    qBtn.dataset.sortKey = quickSpecs[qi].key;
    qBtn.textContent = quickSpecs[qi].shortLabel;
    quickRow.appendChild(qBtn);
  }
  root.appendChild(quickRow);

  var listWrap = document.createElement('div');
  listWrap.className = 'table-list';
  listWrap.style.marginTop = '8px';
  root.appendChild(listWrap);

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(workspace);

  var subEl = document.getElementById('vod-sub')!;
  var sortBtn = document.getElementById('vod-sort-btn')!;
  var reloadBtn = document.getElementById('vod-reload')!;
  var vList: VirtualList<(typeof allEntries)[0]> | null = null;
  var displayList: typeof allEntries = [];

  var focusActiveCategory = () => {
    var activeCatBtn = (catListEl.querySelector('.cat-row.active') ||
      catListEl.firstElementChild) as HTMLElement | null;
    focusElement(activeCatBtn);
  };

  var renderCategories = () => {
    var updatedFav = 0;
    for (var fi = 0; fi < allEntries.length; fi++) {
      if (host.storage.isFavourite(allEntries[fi].item.name)) updatedFav++;
    }
    catEntries[1].count = updatedFav;
    catListEl.innerHTML = '';
    for (var idx = 0; idx < catEntries.length; idx++) {
      ((entry: { id: string; name: string; count: number }, rowIdx: number) => {
        var cBtn = document.createElement('button');
        cBtn.type = 'button';
        cBtn.className = 'cat-row' + (entry.id === currentCat ? ' active' : '');
        cBtn.innerHTML =
          '<span class="cat-row-label">' +
          escapeHtml(entry.name) +
          '</span><span class="cat-row-count">' +
          entry.count +
          '</span>';
        cBtn.addEventListener('click', () => {
          currentCat = entry.id;
          renderCategories();
          applySortAndFilter(true);
        });
        cBtn.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
            host.focusNavRail();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            if (vList && displayList.length > 0) {
              vList.focusIndex(vList.getFocusedIndex(), true);
            } else {
              focusElement(sortBtn);
            }
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (rowIdx > 0) {
              var prevCat = catListEl.children[rowIdx - 1] as HTMLElement;
              focusElement(prevCat);
              prevCat.scrollIntoView({ block: 'nearest' });
            }
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (rowIdx < catEntries.length - 1) {
              var nextCat = catListEl.children[rowIdx + 1] as HTMLElement;
              focusElement(nextCat);
              nextCat.scrollIntoView({ block: 'nearest' });
            }
          }
        });
        catListEl.appendChild(cBtn);
      })(catEntries[idx], idx);
    }
  };

  var syncControls = () => {
    sortBtn.textContent = '↕  Sort: ' + vodSortLabel(currentSort) + ' ▾';
    var qEls = quickRow.querySelectorAll('[data-sort-key]');
    for (var i = 0; i < qEls.length; i++) {
      var b = qEls[i] as HTMLElement;
      b.className = 'tv-btn' + (b.dataset.sortKey === currentSort ? ' active' : '');
    }
    var catObj = catEntries.find((c) => c.id === currentCat) || catEntries[0];
    subEl.textContent =
      displayList.length +
      ' of ' +
      allEntries.length +
      ' ' +
      (series ? 'shows' : 'movies') +
      ' • ' +
      catObj.name +
      ' • ' +
      vodSortLabel(currentSort);
  };

  var openEntryOptions = (entry: (typeof allEntries)[0]) => {
    var isFav = host.storage.isFavourite(entry.item.name);
    showMenu('★', entry.item.name, [
      { label: series ? '📺  Open Seasons & Episodes' : '▶  Play Movie' },
      { label: isFav ? '☆  Remove from My List' : '★  Add to My List' }
    ]).then((choice) => {
      if (choice === 0) {
        if (series) openSeriesDetailScreen(host, entry.item.name, entry.item.id, false, 'SERIES');
        else playVodWithResumeCheck(host, entry.item.name, entry.item.url, entry.displaySubtitle, 'MOVIES');
      } else if (choice === 1) {
        host.storage.setFavourite(
          entry.item.name,
          entry.item.url,
          {
            logoUrl: entry.item.logo,
            streamId: entry.item.id,
            sourceLabel: series ? 'TV Show' : 'Movie'
          },
          !isFav
        );
        renderCategories();
        if (vList) vList.refreshVisible();
        showToast(isFav ? 'Removed from My List' : 'Added to My List ★');
      }
    });
  };

  var applySortAndFilter = (focusList: boolean, matchLastOpened?: boolean) => {
    var listHadFocus = !!(vList && listWrap.contains(document.activeElement));
    host.storage.setVodSortMode(series, currentSort);
    host.storage.updateSettings(
      series ? { series_selected_cat: currentCat } : { movies_selected_cat: currentCat }
    );
    displayList = allEntries.filter((e) => {
      if (currentCat === '__FAV__') return host.storage.isFavourite(e.item.name);
      if (!currentCat) return true;
      return e.item.category === currentCat;
    });
    sortVodEntries(displayList, currentSort);
    syncControls();

    var startIdx = 0;
    if (matchLastOpened) {
      var stNow = host.storage.getSettings();
      var matchTarget = series ? stNow.last_opened_series_id || '' : host.lastPlayingUrl || '';
      var fallbackName = series ? stNow.last_opened_series_name || '' : host.lastPlayingName || '';
      var matched = false;
      if (matchTarget) {
        for (var mi = 0; mi < displayList.length; mi++) {
          if (series ? displayList[mi].item.id === matchTarget : displayList[mi].item.url === matchTarget) {
            startIdx = mi;
            matched = true;
            break;
          }
        }
      }
      if (!matched && fallbackName) {
        for (var ni = 0; ni < displayList.length; ni++) {
          if (displayList[ni].item.name === fallbackName) {
            startIdx = ni;
            break;
          }
        }
      }
    }

    if (!vList) {
      vList = new VirtualList({
        container: listWrap,
        items: displayList,
        rowHeight: window.innerWidth >= 1400 ? 124 : 90,
        initialIndex: startIdx,
        renderRow: (entry, _idx, el) => {
          var prog = !series ? host.storage.getVodProgress(entry.item.url) : null;
          var badgeText = series ? 'SEASONS ▸' : '▶ PLAY';
          if (!series && prog && prog.watched) badgeText = '✓ WATCHED';
          else if (!series && host.storage.hasResumePoint(prog)) {
            badgeText = '▶ ' + formatDurationMs(prog!.pos);
          }

          el.className = 'media-row';
          el.style.marginBottom = '0';
          el.innerHTML = '';

          var poster = document.createElement('div');
          poster.className = 'media-poster';
          poster.textContent = channelInitials(entry.item.name);
          if (entry.item.logo && /^https?:\/\//i.test(entry.item.logo)) {
            var img = document.createElement('img');
            img.alt = '';
            img.loading = 'lazy';
            img.src = entry.item.logo;
            img.onerror = () => {
              if (img.parentNode) img.parentNode.removeChild(img);
            };
            img.onload = () => {
              poster.textContent = '';
              poster.appendChild(img);
            };
          }
          el.appendChild(poster);

          var info = document.createElement('div');
          info.className = 'media-info';
          var isFav = host.storage.isFavourite(entry.item.name);
          info.innerHTML =
            '<div class="media-title">' +
            escapeHtml(entry.item.name + (isFav ? '  ★' : '')) +
            '</div><div class="media-sub">' +
            escapeHtml(entry.displaySubtitle) +
            '</div>';
          el.appendChild(info);

          var badge = document.createElement('div');
          badge.className = 'action-row-badge';
          badge.textContent = badgeText;
          el.appendChild(badge);
        },
        onSelect: (entry) => {
          if (series) {
            openSeriesDetailScreen(host, entry.item.name, entry.item.id, false, 'SERIES');
          } else {
            playVodWithResumeCheck(host, entry.item.name, entry.item.url, entry.displaySubtitle, 'MOVIES');
          }
        },
        onLongPress: (entry) => openEntryOptions(entry),
        onRight: (entry) => openEntryOptions(entry),
        onLeft: () => focusActiveCategory(),
        onTop: () => {
          var chip = (quickRow.querySelector('.tv-btn.active') || quickRow.firstElementChild) as HTMLElement | null;
          focusElement(chip);
        }
      });
    } else {
      vList.setItems(displayList, startIdx, focusList || listHadFocus);
    }

    if (focusList || listHadFocus) {
      if (displayList.length > 0 && vList) {
        vList.focusIndex(startIdx, true);
      } else {
        focusActiveCategory();
      }
    }
  };

  sortBtn.addEventListener('click', () => {
    showMenu(
      '↕',
      series ? 'Sort TV Shows' : 'Sort Movies',
      VOD_SORT_OPTIONS.map((o) => ({ label: o.label, checked: o.key === currentSort }))
    ).then((idx) => {
      if (idx !== null && VOD_SORT_OPTIONS[idx]) {
        currentSort = VOD_SORT_OPTIONS[idx].key;
        applySortAndFilter(false);
      }
    });
  });

  var qButtons = quickRow.querySelectorAll('[data-sort-key]');
  for (var qb = 0; qb < qButtons.length; qb++) {
    ((btnEl: HTMLElement, qIdx: number) => {
      btnEl.addEventListener('click', () => {
        currentSort = btnEl.dataset.sortKey as VodSortMode;
        applySortAndFilter(false);
      });
      btnEl.addEventListener('keydown', (e: KeyboardEvent) => {
        var code = e.keyCode || e.which;
        if (code === TV_KEYS.LEFT) {
          e.preventDefault();
          e.stopPropagation();
          if (qIdx > 0) focusElement(qButtons[qIdx - 1] as HTMLElement);
          else focusActiveCategory();
        } else if (code === TV_KEYS.RIGHT) {
          e.preventDefault();
          e.stopPropagation();
          if (qIdx < qButtons.length - 1) focusElement(qButtons[qIdx + 1] as HTMLElement);
        } else if (code === TV_KEYS.UP) {
          e.preventDefault();
          e.stopPropagation();
          focusElement(sortBtn);
        } else if (code === TV_KEYS.DOWN) {
          e.preventDefault();
          e.stopPropagation();
          if (vList && displayList.length > 0) vList.focusIndex(vList.getFocusedIndex(), true);
        }
      });
    })(qButtons[qb] as HTMLElement, qb);
  }

  sortBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); focusActiveCategory(); }
    else if (code === TV_KEYS.RIGHT) { e.preventDefault(); e.stopPropagation(); focusElement(reloadBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusElement(qButtons[0] as HTMLElement); }
  });
  reloadBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); focusElement(sortBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusElement((qButtons[qButtons.length - 1] || qButtons[0]) as HTMLElement); }
  });

  reloadBtn.addEventListener('click', () => renderVodCatalogScreen(host, series, true));
  renderCategories();
  applySortAndFilter(true, true);
}

export async function openSeriesDetailScreen(
  host: BrowseHost,
  seriesName: string,
  seriesId: string,
  restoreEpisodeFocus?: boolean,
  returnSection?: NavSection
): Promise<void> {
  var primary = host.storage.getPrimaryXtreamSource();
  if (!primary && seriesId.indexOf('m3u_series:') !== 0) {
    showMessage('📺', seriesName, 'Connect an Xtream Codes account in Sources to open episodes.');
    return;
  }

  var effectiveBack: NavSection =
    returnSection || host.storage.getSettings().last_opened_series_back || 'SERIES';
  var backLabel =
    effectiveBack === 'SEARCH'
      ? '← Back to Search'
      : effectiveBack === 'FAVOURITES'
      ? '← Back to My List'
      : '← Back to TV Shows';

  host.storage.updateSettings({
    last_opened_series_id: seriesId,
    last_opened_series_name: seriesName,
    last_opened_series_back: effectiveBack
  });
  host.contentEl.innerHTML =
    '<div class="page-scroll" id="series-detail-loading" data-series-back="' +
    escapeHtml(effectiveBack) +
    '"><div class="page-heading">' +
    escapeHtml(seriesName) +
    '</div><div class="page-subtitle" style="margin-top:10px;">Loading seasons & episodes…</div></div>';
  var loadingSentinel = document.getElementById('series-detail-loading');

  var detail: SeriesDetail;
  try {
    detail = await fetchSeriesDetail(primary, seriesId, seriesName, host.storage);
    if (loadingSentinel && !host.contentEl.contains(loadingSentinel)) return;
  } catch (err) {
    if (loadingSentinel && !host.contentEl.contains(loadingSentinel)) return;
    host.contentEl.innerHTML =
      '<div class="page-scroll" data-series-back="' +
      escapeHtml(effectiveBack) +
      '"><div class="page-heading">Could Not Load Series</div>' +
      '<div class="page-subtitle text-red" style="margin:10px 0 16px 0;">' +
      escapeHtml(err instanceof Error ? err.message : String(err)) +
      '</div><button type="button" class="tv-btn primary" id="ser-back">' +
      escapeHtml(backLabel) +
      '</button></div>';
    var bk = document.getElementById('ser-back') as HTMLElement;
    bk.addEventListener('click', () => host.navigate(effectiveBack));
    focusElement(bk);
    return;
  }

  if (detail.seasons.length === 0) {
    host.contentEl.innerHTML =
      '<div class="page-scroll" data-series-back="' +
      escapeHtml(effectiveBack) +
      '"><div class="page-heading">' +
      escapeHtml(detail.name) +
      '</div><div class="page-subtitle" style="margin:10px 0 16px 0;">Your provider returned no playable episodes for this series.</div>' +
      '<button type="button" class="tv-btn primary" id="ser-empty-back">' +
      escapeHtml(backLabel) +
      '</button></div>';
    var emptyBk = document.getElementById('ser-empty-back') as HTMLElement;
    emptyBk.addEventListener('click', () => host.navigate(effectiveBack));
    focusElement(emptyBk);
    return;
  }

  var totalEpCount = 0;
  for (var siCount = 0; siCount < detail.seasons.length; siCount++) {
    totalEpCount += detail.seasons[siCount].episodes.length;
  }

  var wrap = document.createElement('div');
  wrap.className = 'page-scroll';
  wrap.setAttribute('data-series-back', effectiveBack);

  var topRow = document.createElement('div');
  topRow.className = 'controls-row';
  var backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'tv-btn';
  backBtn.textContent = backLabel;
  backBtn.addEventListener('click', () => host.navigate(effectiveBack));

  var favBtn = document.createElement('button');
  favBtn.type = 'button';
  favBtn.className = 'tv-btn';
  var syncFavBtn = () => {
    var favNow = host.storage.isFavourite(detail.name);
    favBtn.textContent = favNow ? '★  In My List' : '☆  Add to My List';
    favBtn.className = 'tv-btn' + (favNow ? ' active' : '');
  };
  syncFavBtn();
  favBtn.addEventListener('click', () => {
    var favNow = host.storage.isFavourite(detail.name);
    host.storage.setFavourite(
      detail.name,
      detail.seriesId,
      { logoUrl: detail.cover, streamId: detail.seriesId, sourceLabel: 'TV Show' },
      !favNow
    );
    syncFavBtn();
    showToast(!favNow ? 'Added to My List ★' : 'Removed from My List');
  });

  topRow.appendChild(backBtn);
  topRow.appendChild(favBtn);
  wrap.appendChild(topRow);

  var infoRow = document.createElement('div');
  infoRow.style.display = 'flex';
  infoRow.style.flexDirection = 'row';
  infoRow.style.margin = '12px 0 16px 0';
  infoRow.appendChild(makeLogoElement(detail.name, detail.cover));
  var metaBox = document.createElement('div');
  metaBox.style.flex = '1';
  metaBox.innerHTML =
    '<div class="page-heading">' +
    escapeHtml(detail.name) +
    '</div><div class="page-subtitle">' +
    escapeHtml(
      [
        detail.seasons.length + ' Season' + (detail.seasons.length === 1 ? '' : 's'),
        totalEpCount + ' Episodes',
        detail.genre,
        detail.rating ? '★ ' + detail.rating : ''
      ]
        .filter(Boolean)
        .join(' • ')
    ) +
    '</div><div class="text-muted" style="font-size:16px;margin-top:8px;">' +
    escapeHtml(detail.plot) +
    '</div>';
  infoRow.appendChild(metaBox);
  wrap.appendChild(infoRow);

  var seasonsLabel = document.createElement('div');
  seasonsLabel.className = 'page-section-tag';
  seasonsLabel.style.marginBottom = '8px';
  seasonsLabel.textContent = 'SEASONS (SELECT TO VIEW EPISODES)';
  wrap.appendChild(seasonsLabel);

  var seasonsRow = document.createElement('div');
  seasonsRow.className = 'controls-row';
  wrap.appendChild(seasonsRow);

  var epSummaryLabel = document.createElement('div');
  epSummaryLabel.className = 'page-section-tag';
  epSummaryLabel.style.margin = '4px 0 8px 0';
  wrap.appendChild(epSummaryLabel);

  var epHost = document.createElement('div');
  wrap.appendChild(epHost);

  var savedSeason = host.storage.getSettings().last_opened_series_season || '';
  var matchedPlayingSeason = '';
  if (restoreEpisodeFocus && host.lastPlayingUrl) {
    for (var msi = 0; msi < detail.seasons.length && !matchedPlayingSeason; msi++) {
      var mSeas = detail.seasons[msi];
      for (var mei = 0; mei < mSeas.episodes.length; mei++) {
        if (mSeas.episodes[mei].url === host.lastPlayingUrl) {
          matchedPlayingSeason = mSeas.seasonKey;
          break;
        }
      }
    }
  }
  var activeSeason =
    matchedPlayingSeason ||
    (restoreEpisodeFocus && savedSeason && detail.seasons.some((x) => x.seasonKey === savedSeason)
      ? savedSeason
      : detail.seasons[0].seasonKey);

  var focusActiveSeasonTab = () => {
    var activeTab = (seasonsRow.querySelector('.tv-btn.active') ||
      seasonsRow.firstElementChild) as HTMLElement | null;
    if (activeTab) {
      focusElement(activeTab);
      activeTab.scrollIntoView({ block: 'nearest' });
    }
  };

  backBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); host.focusNavRail(); }
    else if (code === TV_KEYS.RIGHT) { e.preventDefault(); e.stopPropagation(); focusElement(favBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusActiveSeasonTab(); }
  });
  favBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); focusElement(backBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusActiveSeasonTab(); }
  });

  var renderSeasons = (preserveFocus?: boolean) => {
    seasonsRow.innerHTML = '';
    var sBtns: HTMLElement[] = [];
    for (var s = 0; s < detail.seasons.length; s++) {
      ((seas: (typeof detail.seasons)[0], sIdx: number) => {
        var watchedInSeas = 0;
        for (var wi = 0; wi < seas.episodes.length; wi++) {
          var wp = host.storage.getVodProgress(seas.episodes[wi].url);
          if (wp && wp.watched) watchedInSeas++;
        }
        var tabCountLabel =
          watchedInSeas === 0
            ? '(' + seas.episodes.length + ')'
            : watchedInSeas >= seas.episodes.length
            ? '(' + seas.episodes.length + ' ✓)'
            : '(' + watchedInSeas + '/' + seas.episodes.length + ' ✓)';

        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'tv-btn' + (seas.seasonKey === activeSeason ? ' active' : '');
        b.textContent = seas.label + ' ' + tabCountLabel;
        b.addEventListener('click', () => {
          activeSeason = seas.seasonKey;
          host.storage.updateSettings({ last_opened_series_season: activeSeason });
          renderSeasons(true);
          renderEpisodes();
        });
        b.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
            if (sIdx > 0) focusElement(sBtns[sIdx - 1]);
            else host.focusNavRail();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            if (sIdx < sBtns.length - 1) focusElement(sBtns[sIdx + 1]);
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (!moveSpatialFocus(seasonsRow, 'up')) focusElement(backBtn);
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (!moveSpatialFocus(seasonsRow, 'down')) {
              focusElement(epHost.querySelector('.action-row') as HTMLElement);
            }
          }
        });
        sBtns.push(b);
        seasonsRow.appendChild(b);
      })(detail.seasons[s], s);
    }
    if (preserveFocus) focusActiveSeasonTab();
  };

  var renderEpisodes = (): HTMLElement | null => {
    epHost.innerHTML = '';
    var seasIdx = -1;
    for (var siFind = 0; siFind < detail.seasons.length; siFind++) {
      if (detail.seasons[siFind].seasonKey === activeSeason) {
        seasIdx = siFind;
        break;
      }
    }
    var seas = seasIdx >= 0 ? detail.seasons[seasIdx] : null;
    if (!seas) return null;

    var watchedInActive = 0;
    for (var wc = 0; wc < seas.episodes.length; wc++) {
      var cp = host.storage.getVodProgress(seas.episodes[wc].url);
      if (cp && cp.watched) watchedInActive++;
    }
    epSummaryLabel.textContent =
      seas.label.toUpperCase() +
      ' • ' +
      seas.episodes.length +
      ' EPISODES' +
      (watchedInActive > 0 ? ' • ' + watchedInActive + '/' + seas.episodes.length + ' WATCHED ✓' : '');

    var epRows: HTMLElement[] = [];
    var restoreTarget: HTMLElement | null = null;

    for (var i = 0; i < seas.episodes.length; i++) {
      ((ep: (typeof seas.episodes)[0], idx: number) => {
        var prog = host.storage.getVodProgress(ep.url);
        var isWatched = !!(prog && prog.watched);
        var badgeText = '▶ PLAY';
        if (isWatched) badgeText = '✓ WATCHED';
        else if (host.storage.hasResumePoint(prog)) badgeText = '▶ ' + formatDurationMs(prog!.pos);

        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'action-row';
        row.innerHTML =
          '<div><div class="action-row-title">' +
          (isWatched ? '✓  ' : '') +
          'E' +
          ep.episodeNum +
          '  •  ' +
          escapeHtml(ep.title) +
          '</div><div class="action-row-sub">' +
          escapeHtml(ep.plot || 'Season ' + seas!.seasonKey + ' Episode ' + ep.episodeNum) +
          '</div></div><div class="action-row-badge' +
          (isWatched ? ' watched' : '') +
          '">' +
          badgeText +
          '</div>';

        var launchEp = (ignoreResume?: boolean) => {
          host.storage.updateSettings({
            last_opened_series_id: detail.seriesId,
            last_opened_series_name: detail.name,
            last_opened_series_season: seas!.seasonKey,
            last_opened_series_back: effectiveBack
          });
          var futureQueue: SeriesQueueEntry[] = [];
          for (var qi = idx + 1; qi < seas!.episodes.length; qi++) {
            futureQueue.push({ seasonKey: seas!.seasonKey, episode: seas!.episodes[qi] });
          }
          for (var sj = seasIdx + 1; sj < detail.seasons.length; sj++) {
            var nextSeas = detail.seasons[sj];
            for (var qk = 0; qk < nextSeas.episodes.length; qk++) {
              futureQueue.push({ seasonKey: nextSeas.seasonKey, episode: nextSeas.episodes[qk] });
            }
          }
          var nextItem = futureQueue[0];
          var nextMeta = nextItem
            ? {
                seriesId: detail.seriesId,
                seriesName: detail.name,
                seasonKey: nextItem.seasonKey,
                episode: nextItem.episode,
                queue: futureQueue,
                queueIndex: 0
              }
            : undefined;
          var epTitle = detail.name + ' • S' + seas!.seasonKey + 'E' + ep.episodeNum + ' ' + ep.title;
          var epSub = 'Season ' + seas!.seasonKey + ' Episode ' + ep.episodeNum;
          var expDurMs = (ep.durationSec || 0) * 1000;
          if (ignoreResume) {
            host.playSession({
              title: epTitle,
              url: ep.url,
              subtitle: epSub,
              isVod: true,
              resumePosMs: 0,
              expectedDurMs: expDurMs,
              backSection: 'SERIES_DETAIL',
              seriesNextEpisode: nextMeta
            });
          } else {
            playVodWithResumeCheck(host, epTitle, ep.url, epSub, 'SERIES_DETAIL', nextMeta, expDurMs);
          }
        };

        var openEpOptions = () => {
          var epProg = host.storage.getVodProgress(ep.url);
          var watched = !!(epProg && epProg.watched);
          var allSeasonWatched = seas!.episodes.every((eItem) => {
            var p = host.storage.getVodProgress(eItem.url);
            return !!(p && p.watched);
          });
          showMenu('📺', 'E' + ep.episodeNum + ' • ' + ep.title, [
            { label: '▶  Play Episode' },
            { label: '↻  Play from Beginning' },
            { label: watched ? '○  Mark Unwatched' : '✓  Mark Watched' },
            { label: allSeasonWatched ? '○  Mark Season Unwatched' : '✓  Mark Season Watched' }
          ]).then((choice) => {
            if (choice === 0) launchEp(false);
            else if (choice === 1) launchEp(true);
            else if (choice === 2) {
              host.storage.markVodWatched(ep.url, !watched, (ep.durationSec || 0) * 1000);
              renderSeasons(false);
              renderEpisodes();
              focusElement(epRows[idx] || (epHost.firstElementChild as HTMLElement));
              showToast(!watched ? 'Episode marked watched ✓' : 'Marked unwatched');
            } else if (choice === 3) {
              var targetWatched = !allSeasonWatched;
              for (var mi = 0; mi < seas!.episodes.length; mi++) {
                var se = seas!.episodes[mi];
                host.storage.markVodWatched(se.url, targetWatched, (se.durationSec || 0) * 1000);
              }
              renderSeasons(false);
              renderEpisodes();
              focusElement(epRows[idx] || (epHost.firstElementChild as HTMLElement));
              showToast(targetWatched ? seas!.label + ' marked watched ✓' : seas!.label + ' unmarked');
            }
          });
        };

        attachLongPressOk(row, () => launchEp(false), openEpOptions);
        row.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (idx > 0) {
              focusElement(epRows[idx - 1]);
              epRows[idx - 1].scrollIntoView({ block: 'nearest' });
            } else {
              focusActiveSeasonTab();
            }
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (idx < epRows.length - 1) {
              focusElement(epRows[idx + 1]);
              epRows[idx + 1].scrollIntoView({ block: 'nearest' });
            }
          } else if (isLeftKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            host.focusNavRail();
          } else if (isRightKey(e) || code === TV_KEYS.INFO) {
            e.preventDefault();
            e.stopPropagation();
            openEpOptions();
          }
        });
        if (
          (host.lastPlayingUrl && ep.url === host.lastPlayingUrl) ||
          (!restoreTarget &&
            host.lastPlayingName &&
            host.lastPlayingName.indexOf(detail.name + ' • S' + seas.seasonKey + 'E' + ep.episodeNum + ' ') === 0)
        ) {
          restoreTarget = row;
        }
        epRows.push(row);
        epHost.appendChild(row);
      })(seas.episodes[i], i);
    }
    return restoreTarget;
  };

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);
  renderSeasons(false);
  var restoredEp = renderEpisodes();
  if (restoreEpisodeFocus && restoredEp) {
    focusElement(restoredEp);
    restoredEp.scrollIntoView({ block: 'center' });
    window.requestAnimationFrame(() => {
      if (restoredEp && document.body.contains(restoredEp)) {
        restoredEp.scrollIntoView({ block: 'center' });
      }
    });
  } else {
    focusActiveSeasonTab();
  }
}

interface FavRowItem extends ChannelItem {
  isSeries: boolean;
  isMovie: boolean;
  isArchive: boolean;
  seriesId: string;
}

export function renderFavouritesScreen(host: BrowseHost): void {
  var favs = host.storage.getFavourites();
  var sortMode = host.storage.getFavSortMode();
  var items: FavRowItem[] = favs.map((f) => {
    var meta = host.storage.getFavouriteMeta(f.name);
    var liveMatch = host.liveCatalog
      ? host.liveCatalog.channels.find((c) => c.url === f.url || c.name === f.name)
      : undefined;
    var trimmedUrl = (f.url || '').trim();
    var isArchiveFav = isArchiveMyListUrl(trimmedUrl, meta ? meta.sourceLabel : '');
    var isSeriesFav =
      !isArchiveFav &&
      ((meta && meta.sourceLabel === 'TV Show') ||
        !/^https?:\/\//i.test(trimmedUrl) ||
        trimmedUrl.indexOf('m3u_series:') === 0);
    var isMovieFav =
      isArchiveFav ||
      (!isSeriesFav && ((meta && meta.sourceLabel === 'Movie') || /\/movie\//i.test(trimmedUrl)));
    var seriesId = isSeriesFav ? (meta && meta.streamId) || trimmedUrl : '';
    return {
      name: f.name,
      category: 'My List',
      url: f.url,
      logo: (meta && meta.logoUrl) || (liveMatch && liveMatch.logo) || '',
      streamId: (meta && meta.streamId) || (liveMatch && liveMatch.streamId) || '',
      hasCatchup: !!(liveMatch && liveMatch.hasCatchup),
      epgChannelId: '',
      sourceLabel: isArchiveFav
        ? ((meta && meta.streamId ? meta.streamId + ' • ' : '') + 'Free VOD (Internet Archive)')
        : isSeriesFav
        ? 'TV Show • Seasons & Episodes'
        : isMovieFav
        ? 'Movie'
        : (meta && meta.sourceLabel) || (liveMatch && liveMatch.sourceLabel) || 'Saved favourite',
      xtreamServer: liveMatch && liveMatch.xtreamServer,
      xtreamUser: liveMatch && liveMatch.xtreamUser,
      xtreamPass: liveMatch && liveMatch.xtreamPass,
      isSeries: isSeriesFav,
      isMovie: isMovieFav,
      isArchive: isArchiveFav,
      seriesId: seriesId
    };
  });

  var favRank = (x: FavRowItem) => (x.isSeries ? 0 : x.isMovie ? 1 : 2);
  items.sort((a, b) => {
    if (sortMode === 'category') {
      var ra = favRank(a);
      var rb = favRank(b);
      if (ra !== rb) return ra - rb;
      return compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
    }
    var cmp = compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
    return sortMode === 'za' ? -cmp : cmp;
  });

  var seriesCount = 0;
  var movieCount = 0;
  var liveCount = 0;
  for (var ci = 0; ci < items.length; ci++) {
    if (items[ci].isSeries) seriesCount++;
    else if (items[ci].isMovie) movieCount++;
    else liveCount++;
  }
  var countParts: string[] = [items.length + ' saved title' + (items.length === 1 ? '' : 's')];
  if (seriesCount > 0) countParts.push(seriesCount + ' TV Show' + (seriesCount === 1 ? '' : 's'));
  if (movieCount > 0) countParts.push(movieCount + ' Movie' + (movieCount === 1 ? '' : 's'));
  if (liveCount > 0) countParts.push(liveCount + ' Live TV');

  var sortLabel =
    sortMode === 'category' ? '↕ Sort: Category' : sortMode === 'za' ? '↕ Sort: Z–A' : '↕ Sort: A–Z';

  var wrap = document.createElement('div');
  wrap.className = 'guide-content';
  wrap.style.padding = '22px 28px';

  var header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML =
    '<div><div class="page-section-tag">FAVOURITES</div><div class="page-heading">My List</div>' +
    '<div class="page-subtitle">' +
    (items.length === 0
      ? 'Nothing saved yet. Hold OK or press → Options on any channel to save it.'
      : escapeHtml(countParts.join(' • '))) +
    '</div></div><div class="guide-btn-row"><button type="button" class="tv-btn" id="fav-sort">' +
    sortLabel +
    '</button></div>';
  wrap.appendChild(header);

  var listEl = document.createElement('div');
  listEl.className = 'table-list';
  wrap.appendChild(listEl);

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);

  document.getElementById('fav-sort')!.addEventListener('click', () => {
    var modes: Array<{ key: 'category' | 'az' | 'za'; label: string }> = [
      { key: 'category', label: '📂  By Category (TV Shows → Movies → Live TV)' },
      { key: 'az', label: 'Title (A–Z)' },
      { key: 'za', label: 'Title (Z–A)' }
    ];
    showMenu(
      '↕',
      'Sort My List',
      modes.map((m) => ({ label: m.label, checked: m.key === sortMode }))
    ).then((idx) => {
      if (idx !== null && modes[idx]) {
        host.storage.setFavSortMode(modes[idx].key);
        renderFavouritesScreen(host);
      }
    });
  });

  if (items.length === 0) {
    var emptyBtn = document.createElement('button');
    emptyBtn.type = 'button';
    emptyBtn.className = 'tv-btn primary';
    emptyBtn.textContent = 'Browse Free TV';
    emptyBtn.style.alignSelf = 'flex-start';
    emptyBtn.addEventListener('click', () => host.navigate('FREE TV'));
    listEl.appendChild(emptyBtn);
    focusElement(emptyBtn);
    return;
  }

  var openFavItem = (ch: FavRowItem, idx: number) => {
    if (ch.isSeries) {
      openSeriesDetailScreen(host, ch.name, ch.seriesId || ch.url, false, 'FAVOURITES');
      return;
    }
    if (ch.isArchive) {
      openArchiveItemAndPlay(host, ch.name, ch.url, ch.streamId, 'FAVOURITES');
      return;
    }
    if (ch.isMovie) {
      playVodWithResumeCheck(host, ch.name, ch.url, ch.sourceLabel, 'FAVOURITES');
      return;
    }
    var liveOnly = items.filter((x) => !x.isSeries && !x.isMovie);
    var liveIdx = 0;
    for (var li = 0; li < liveOnly.length; li++) {
      if (liveOnly[li].url === ch.url && liveOnly[li].name === ch.name) {
        liveIdx = li;
        break;
      }
    }
    host.playSession({
      title: ch.name,
      url: ch.url,
      subtitle: ch.sourceLabel,
      streamId: ch.streamId,
      channelList: liveOnly.map((c) => ({ name: c.name, url: c.url, streamId: c.streamId, subtitle: c.sourceLabel })),
      channelIndex: liveIdx,
      backSection: 'FAVOURITES'
    });
  };

  var openFavOptions = (ch: FavRowItem, idx: number) => {
    if (ch.isSeries) {
      showMenu('★', ch.name, [
        { label: '📺  Open Seasons & Episodes' },
        { label: '☆  Remove from My List' }
      ]).then((choice) => {
        if (choice === 0) openSeriesDetailScreen(host, ch.name, ch.seriesId || ch.url, false, 'FAVOURITES');
        else if (choice === 1) {
          host.storage.setFavourite(ch.name, ch.url, { logoUrl: '', streamId: '', sourceLabel: '' }, false);
          renderFavouritesScreen(host);
          showToast('Removed from My List');
        }
      });
      return;
    }
    if (ch.isArchive) {
      showMenu('★', ch.name, [
        { label: '▶  Play / Select Video Files' },
        { label: '☆  Remove from My List' }
      ]).then((choice) => {
        if (choice === 0) openArchiveItemAndPlay(host, ch.name, ch.url, ch.streamId, 'FAVOURITES');
        else if (choice === 1) {
          host.storage.setFavourite(ch.name, ch.url, { logoUrl: '', streamId: '', sourceLabel: '' }, false);
          renderFavouritesScreen(host);
          showToast('Removed from My List');
        }
      });
      return;
    }
    openChannelOptionsDialog(host, ch, () => renderFavouritesScreen(host), items, idx, 'FAVOURITES');
  };

  var stFav = host.storage.getSettings();
  var favStartIdx = 0;
  var favMatched = false;
  if (host.lastPlayingUrl) {
    for (var fi = 0; fi < items.length; fi++) {
      if (!items[fi].isSeries && items[fi].url === host.lastPlayingUrl) {
        favStartIdx = fi;
        favMatched = true;
        break;
      }
    }
  }
  if (!favMatched && stFav.last_opened_series_id) {
    for (var fsi = 0; fsi < items.length; fsi++) {
      if (items[fsi].isSeries) {
        var sid = items[fsi].seriesId || items[fsi].url;
        if (sid === stFav.last_opened_series_id) {
          favStartIdx = fsi;
          favMatched = true;
          break;
        }
      }
    }
  }
  if (!favMatched && (host.lastPlayingName || stFav.last_opened_series_name)) {
    for (var fni = 0; fni < items.length; fni++) {
      if (items[fni].isSeries && stFav.last_opened_series_name && items[fni].name === stFav.last_opened_series_name) {
        favStartIdx = fni;
        break;
      }
      if (!items[fni].isSeries && host.lastPlayingName && items[fni].name === host.lastPlayingName) {
        favStartIdx = fni;
        break;
      }
    }
  }

  var vList = new VirtualList<FavRowItem>({
    container: listEl,
    items: items,
    initialIndex: favStartIdx,
    rowHeight: window.innerWidth >= 1400 ? 88 : 66,
    renderRow: (ch, _idx, el) => {
      var epg = !ch.isSeries && !ch.isMovie && ch.streamId ? host.epgCache[ch.streamId] : null;
      el.className = 'ch-row';
      el.innerHTML = '';

      var colCh = document.createElement('div');
      colCh.className = 'col-ch';
      colCh.appendChild(makeLogoElement(ch.name, ch.logo, true));
      var nm = document.createElement('div');
      nm.className = 'ch-name-text';
      nm.textContent = ch.name + '  ★';
      colCh.appendChild(nm);
      el.appendChild(colCh);

      var colNow = document.createElement('div');
      colNow.className = 'col-now';
      colNow.textContent = ch.isSeries ? 'TV Show • Seasons & Episodes' : epg ? epg.now : ch.sourceLabel;
      el.appendChild(colNow);

      var colHealth = document.createElement('div');
      colHealth.className = 'col-health text-muted';
      colHealth.textContent = ch.isSeries
        ? '📺 TV SHOW'
        : ch.isArchive
        ? '🎞 FREE VOD'
        : ch.isMovie
        ? '🎬 MOVIE'
        : '📡 LIVE TV';
      el.appendChild(colHealth);
    },
    onSelect: (ch, idx) => openFavItem(ch, idx),
    onLongPress: (ch, idx) => openFavOptions(ch, idx),
    onRight: (ch, idx) => openFavOptions(ch, idx),
    onLeft: () => host.focusNavRail(),
    onTop: () => focusElement(document.getElementById('fav-sort'))
  });

  var favSortEl = document.getElementById('fav-sort')!;
  favSortEl.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      e.stopPropagation();
      host.focusNavRail();
    } else if (code === TV_KEYS.DOWN && items.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      vList.focusIndex(vList.getFocusedIndex(), true);
    }
  });

  vList.focusIndex(favStartIdx, true);
}
