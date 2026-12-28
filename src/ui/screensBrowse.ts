import { probeStreamHealth } from '../api/http';
import { loadFreeTvCatalog } from '../api/m3u';
import {
  buildVodSortEntries,
  fetchProgrammeDetails,
  fetchProviderLiveCatalog,
  fetchSeriesDetail,
  fetchShortEpgPair,
  fetchXtreamVodCatalog,
  sortVodEntries
} from '../api/xtream';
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
  PlayerSession,
  ProviderCategory,
  ProviderLiveCatalog,
  ReleaseUpdateInfo,
  SeriesDetail,
  StreamVersionOption,
  VodCatalog,
  VodSortMode
} from '../types';
import { showConfirm, showMenu, showMessage, showToast } from './dialogs';
import { attachLongPressOk, focusElement, moveSpatialFocus, TV_KEYS } from './remote';
import { VirtualList } from './virtualList';

export interface BrowseHost {
  storage: AppStorage;
  contentEl: HTMLElement;
  focusNavRail: () => void;
  navigate: (section: NavSection, opts?: { forceRefresh?: boolean }) => void;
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
      sub: 'Curated Canadian & international public channels + stream health check',
      badge: 'BROWSE',
      onSelect: () => host.navigate('FREE TV')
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

export function renderSearchScreen(host: BrowseHost): void {
  var wrap = document.createElement('div');
  wrap.className = 'page-scroll';
  var scopes = ['ALL', 'TV GUIDE', 'FREE TV', 'MOVIES', 'SERIES'];
  var activeScope = 'ALL';
  var queryText = '';

  var header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML =
    '<div><div class="page-section-tag">SEARCH</div><div class="page-heading">Search Channels & On Demand</div>' +
    '<div class="page-subtitle">Matches channel names, categories, cached EPG titles, movies, and TV shows (cap 250)</div></div>';
  wrap.appendChild(header);

  var scopeRow = document.createElement('div');
  scopeRow.className = 'controls-row';
  wrap.appendChild(scopeRow);

  var inputRow = document.createElement('div');
  inputRow.className = 'controls-row';
  var inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'tv-input';
  inp.style.flex = '1';
  inp.style.minWidth = '320px';
  inp.placeholder = 'Type channel, movie, show, or programme…';
  var goBtn = document.createElement('button');
  goBtn.type = 'button';
  goBtn.className = 'tv-btn primary';
  goBtn.textContent = '🔎  Search';
  var clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'tv-btn';
  clearBtn.textContent = '✕  Clear';
  inputRow.appendChild(inp);
  inputRow.appendChild(goBtn);
  inputRow.appendChild(clearBtn);
  wrap.appendChild(inputRow);

  var statusLine = document.createElement('div');
  statusLine.className = 'page-subtitle';
  statusLine.style.marginBottom = '10px';
  wrap.appendChild(statusLine);

  var resultsHost = document.createElement('div');
  wrap.appendChild(resultsHost);

  var vodMoviesCache: VodCatalog | null = null;
  var vodSeriesCache: VodCatalog | null = null;

  var renderScopes = () => {
    scopeRow.innerHTML = '';
    for (var i = 0; i < scopes.length; i++) {
      ((sc: string) => {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tv-btn' + (sc === activeScope ? ' active' : '');
        btn.textContent = sc;
        btn.addEventListener('click', () => {
          activeScope = sc;
          renderScopes();
          runSearch();
        });
        scopeRow.appendChild(btn);
      })(scopes[i]);
    }
  };

  var runSearch = async () => {
    queryText = inp.value.trim();
    if (!queryText) {
      statusLine.textContent = 'Enter a keyword above to search.';
      resultsHost.innerHTML = '';
      return;
    }
    var q = queryText.toLowerCase();
    statusLine.textContent = 'Searching…';
    resultsHost.innerHTML = '';

    var hits: Array<{
      kind: 'LIVE' | 'FREE' | 'MOVIE' | 'SERIES';
      name: string;
      sub: string;
      urlOrId: string;
      logo: string;
      streamId?: string;
    }> = [];

    if ((activeScope === 'ALL' || activeScope === 'TV GUIDE') && host.storage.getEnabledPlaylists().length > 0) {
      if (!host.liveCatalog) {
        try {
          host.setLiveCatalog(await fetchProviderLiveCatalog(host.storage, false));
        } catch (_e) {
          // ignore
        }
      }
      if (host.liveCatalog) {
        var lCh = host.liveCatalog.channels;
        for (var li = 0; li < lCh.length && hits.length < 250; li++) {
          var ch = lCh[li];
          var epg = ch.streamId ? host.epgCache[ch.streamId] : null;
          var epgText = epg ? (epg.now + ' ' + epg.next).toLowerCase() : '';
          if (
            ch.name.toLowerCase().indexOf(q) !== -1 ||
            ch.category.toLowerCase().indexOf(q) !== -1 ||
            epgText.indexOf(q) !== -1
          ) {
            hits.push({
              kind: 'LIVE',
              name: ch.name,
              sub: 'TV Guide • ' + ch.category + (epg && epg.now ? ' • ' + epg.now : ''),
              urlOrId: ch.url,
              logo: ch.logo,
              streamId: ch.streamId
            });
          }
        }
      }
    }

    if (activeScope === 'ALL' || activeScope === 'FREE TV') {
      if (!host.freeCatalog) {
        try {
          host.setFreeCatalog(await loadFreeTvCatalog(host.storage, false));
        } catch (_e) {
          // ignore
        }
      }
      if (host.freeCatalog) {
        var fCh = host.freeCatalog.channels;
        for (var fi = 0; fi < fCh.length && hits.length < 250; fi++) {
          var fc = fCh[fi];
          if (fc.name.toLowerCase().indexOf(q) !== -1 || fc.sourceLabel.toLowerCase().indexOf(q) !== -1) {
            hits.push({
              kind: 'FREE',
              name: fc.name,
              sub: 'Free TV • ' + fc.sourceLabel,
              urlOrId: fc.url,
              logo: fc.logo
            });
          }
        }
      }
    }

    var primarySrc = host.storage.getPrimaryXtreamSource();
    if (primarySrc && (activeScope === 'ALL' || activeScope === 'MOVIES')) {
      if (!vodMoviesCache) {
        try {
          vodMoviesCache = await fetchXtreamVodCatalog(primarySrc, false, host.storage, false);
        } catch (_e) {
          // ignore
        }
      }
      if (vodMoviesCache) {
        for (var mi = 0; mi < vodMoviesCache.items.length && hits.length < 250; mi++) {
          var mv = vodMoviesCache.items[mi];
          if (mv.name.toLowerCase().indexOf(q) !== -1 || mv.genre.toLowerCase().indexOf(q) !== -1) {
            hits.push({
              kind: 'MOVIE',
              name: mv.name,
              sub: 'Movie' + (mv.rating ? ' • ★ ' + mv.rating : ''),
              urlOrId: mv.url,
              logo: mv.logo
            });
          }
        }
      }
    }

    if (primarySrc && (activeScope === 'ALL' || activeScope === 'SERIES')) {
      if (!vodSeriesCache) {
        try {
          vodSeriesCache = await fetchXtreamVodCatalog(primarySrc, true, host.storage, false);
        } catch (_e) {
          // ignore
        }
      }
      if (vodSeriesCache) {
        for (var sri = 0; sri < vodSeriesCache.items.length && hits.length < 250; sri++) {
          var sr = vodSeriesCache.items[sri];
          if (sr.name.toLowerCase().indexOf(q) !== -1 || sr.genre.toLowerCase().indexOf(q) !== -1) {
            hits.push({
              kind: 'SERIES',
              name: sr.name,
              sub: 'TV Show' + (sr.rating ? ' • ★ ' + sr.rating : ''),
              urlOrId: sr.id,
              logo: sr.logo
            });
          }
        }
      }
    }

    statusLine.textContent = hits.length + ' result' + (hits.length === 1 ? '' : 's') + ' for "' + queryText + '"';

    if (hits.length === 0) {
      resultsHost.innerHTML = '<div class="text-muted" style="padding:18px 0;">No matches found. Try another keyword or switch scope.</div>';
      return;
    }

    for (var hi = 0; hi < hits.length; hi++) {
      ((h: typeof hits[0]) => {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'media-row';
        row.appendChild(makeLogoElement(h.name, h.logo, true));

        var info = document.createElement('div');
        info.className = 'media-info';
        info.innerHTML =
          '<div class="media-title">' +
          escapeHtml(h.name) +
          '</div><div class="media-sub">' +
          escapeHtml(h.sub) +
          '</div>';
        row.appendChild(info);

        var badge = document.createElement('div');
        badge.className = 'action-row-badge';
        badge.textContent = h.kind === 'SERIES' ? 'EPISODES' : '▶ PLAY';
        row.appendChild(badge);

        row.addEventListener('click', () => {
          if (h.kind === 'SERIES') {
            openSeriesDetailScreen(host, h.name, h.urlOrId);
            return;
          }
          if (h.kind === 'MOVIE') {
            playVodWithResumeCheck(host, h.name, h.urlOrId, h.sub, 'SEARCH');
            return;
          }
          host.playSession({
            title: h.name,
            url: h.urlOrId,
            subtitle: h.sub,
            streamId: h.streamId,
            backSection: 'SEARCH'
          });
        });
        resultsHost.appendChild(row);
      })(hits[hi]);
    }
  };

  goBtn.addEventListener('click', runSearch);
  clearBtn.addEventListener('click', () => {
    inp.value = '';
    resultsHost.innerHTML = '';
    statusLine.textContent = 'Enter a keyword above to search.';
    focusElement(inp);
  });
  inp.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.ENTER) {
      e.preventDefault();
      runSearch();
    } else if (code === TV_KEYS.LEFT && inp.selectionStart === 0) {
      e.preventDefault();
      host.focusNavRail();
    }
  });

  renderScopes();
  statusLine.textContent = 'Enter a keyword above to search.';
  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);
  focusElement(inp);
}

function openChannelOptionsDialog(
  host: BrowseHost,
  ch: ChannelItem,
  onChanged: () => void,
  channelPool?: ChannelItem[],
  chIdx?: number
): void {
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
        backSection: 'GUIDE'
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
            backSection: 'GUIDE'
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
    '<div class="page-scroll" id="free-tv-loading"><div class="page-heading">Free TV</div><div class="page-subtitle" style="margin-top:10px;">Loading public Canadian & international channels…</div></div>';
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

  var catListEl = document.getElementById('free-cat-list')!;
  var fbTitle = document.getElementById('fb-title')!;
  var fbSource = document.getElementById('fb-source')!;
  var fbHealth = document.getElementById('fb-health')!;
  var fbStatus = document.getElementById('fb-status')!;
  var fbSort = document.getElementById('fb-sort')!;
  var fbHideBtn = document.getElementById('fb-hide-inactive')!;

  var FAV_CAT = '__FAV__';
  var selectedCat = host.storage.getSettings().free_selected_category || 'iptvorg_ca';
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

  var renderCategories = () => {
    var favCnt = 0;
    for (var i = 0; i < data.channels.length; i++) {
      if (host.storage.isFavourite(data.channels[i].name)) favCnt++;
    }
    var entries: Array<{ id: string; name: string; count: number }> = [
      { id: FAV_CAT, name: '★  Favourites', count: favCnt },
      { id: '', name: 'All Free Channels', count: data.channels.length }
    ];
    for (var ci = 0; ci < data.categories.length; ci++) {
      var cat = data.categories[ci];
      entries.push({ id: cat.id, name: cat.name, count: data.catCounts[cat.id] || 0 });
    }
    catListEl.innerHTML = '';
    for (var ei = 0; ei < entries.length; ei++) {
      ((entry: { id: string; name: string; count: number }, idx: number) => {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cat-row' + (entry.id === selectedCat ? ' active' : '');
        btn.innerHTML =
          '<span class="cat-row-label">' +
          escapeHtml(entry.name) +
          '</span><span class="cat-row-count">' +
          entry.count +
          '</span>';
        btn.addEventListener('click', () => {
          selectedCat = entry.id;
          host.storage.updateSettings({ free_selected_category: entry.id });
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
  };

  var openFreeOptions = (ch: ChannelItem, idx: number) => {
    var isFav = host.storage.isFavourite(ch.name);
    var versions = host.getVersions(ch.name, ch.url);
    showMenu('★', ch.name, [
      { label: isFav ? '☆  Remove from My List' : '★  Add to My List' },
      { label: '▶  Play ' + ch.name },
      { label: '⇄  Other Versions (' + versions.length + ')' },
      { label: '↻  Re-check Stream Health' }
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
      (hideInactive ? ' offline hidden' : ' offline');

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

function playVodWithResumeCheck(
  host: BrowseHost,
  title: string,
  url: string,
  subtitle: string,
  backSection: NavSection,
  seriesMeta?: PlayerSession['seriesNextEpisode']
): void {
  var prog = host.storage.getVodProgress(url);
  if (host.storage.hasResumePoint(prog)) {
    var stamp = formatDurationMs(prog!.pos);
    showConfirm(
      '▶',
      title,
      'You watched up to ' + stamp + '. Would you like to resume or start over?',
      '▶  Resume (' + stamp + ')',
      '⟲  Start Over'
    ).then((resume) => {
      host.playSession({
        title: title,
        url: url,
        subtitle: subtitle,
        isVod: true,
        resumePosMs: resume ? prog!.pos : 0,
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
  var section: NavSection = series ? 'SERIES' : 'MOVIES';
  var primary = host.storage.getPrimaryXtreamSource();

  if (!primary) {
    host.contentEl.innerHTML =
      '<div class="page-scroll">' +
      '<div class="page-section-tag">' +
      section +
      '</div><div class="page-heading">Xtream Account Required</div>' +
      '<div class="page-subtitle" style="margin:10px 0 18px 0;">Connect an Xtream Codes account in Sources to browse ' +
      section.toLowerCase() +
      '.</div>' +
      '<button type="button" class="tv-btn primary" id="vod-add-src">+ Open Sources</button></div>';
    var btn = document.getElementById('vod-add-src') as HTMLElement;
    btn.addEventListener('click', () => host.navigate('PROVIDER'));
    focusElement(btn);
    return;
  }

  host.contentEl.innerHTML =
    '<div class="page-scroll"><div class="page-heading">' +
    (series ? 'TV Shows' : 'Movies') +
    '</div><div class="page-subtitle" style="margin-top:10px;">Loading provider catalogue…</div></div>';

  var catalog: VodCatalog;
  try {
    catalog = await fetchXtreamVodCatalog(primary, series, host.storage, !!forceRefresh);
  } catch (err) {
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

  var catOptions: Array<{ id: string; label: string; shortLabel: string }> = [
    { id: '', label: 'All Categories (' + allEntries.length + ')', shortLabel: 'All Categories' },
    { id: '__FAV__', label: '★ My List (' + favCnt + ')', shortLabel: '★ My List' }
  ];
  for (var cIdx = 0; cIdx < catalog.categories.length; cIdx++) {
    var cat = catalog.categories[cIdx];
    var cnt = catCounts[cat.id] || 0;
    if (cnt > 0) {
      catOptions.push({ id: cat.id, label: cat.name + ' (' + cnt + ')', shortLabel: cat.name });
    }
  }

  var currentSort: VodSortMode = host.storage.getVodSortMode(series);
  var currentCat = (series ? settings.series_selected_cat : settings.movies_selected_cat) || '';

  var root = document.createElement('div');
  root.className = 'guide-content';
  root.style.padding = '22px 28px';

  var header = document.createElement('div');
  header.className = 'page-header';
  header.style.marginBottom = '12px';
  header.innerHTML =
    '<div><div class="page-section-tag">' +
    section +
    '</div><div class="page-heading">' +
    (series ? 'TV Shows' : 'Movies') +
    '</div><div class="page-subtitle" id="vod-sub"></div></div>' +
    '<button type="button" class="tv-btn muted" id="vod-reload">↻ Refresh Catalogue</button>';
  root.appendChild(header);

  var primaryRow = document.createElement('div');
  primaryRow.className = 'controls-row';
  primaryRow.innerHTML =
    '<button type="button" class="tv-btn" id="vod-sort-btn"></button>' +
    '<button type="button" class="tv-btn" id="vod-cat-btn"></button>';
  root.appendChild(primaryRow);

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
  host.contentEl.appendChild(root);

  var subEl = document.getElementById('vod-sub')!;
  var sortBtn = document.getElementById('vod-sort-btn')!;
  var catBtn = document.getElementById('vod-cat-btn')!;
  var reloadBtn = document.getElementById('vod-reload')!;
  var vList: VirtualList<(typeof allEntries)[0]> | null = null;
  var displayList: typeof allEntries = [];

  var syncControls = () => {
    sortBtn.textContent = '↕  Sort: ' + vodSortLabel(currentSort) + ' ▾';
    var catObj = catOptions.find((c) => c.id === currentCat) || catOptions[0];
    catBtn.textContent = '☰  ' + catObj.shortLabel + ' ▾';
    catBtn.className = 'tv-btn' + (currentCat ? ' active' : '');
    var qEls = quickRow.querySelectorAll('[data-sort-key]');
    for (var i = 0; i < qEls.length; i++) {
      var b = qEls[i] as HTMLElement;
      b.className = 'tv-btn' + (b.dataset.sortKey === currentSort ? ' active' : '');
    }
    subEl.textContent =
      displayList.length + ' of ' + allEntries.length + ' titles • ' + vodSortLabel(currentSort);
  };

  var applySortAndFilter = (focusList: boolean) => {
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

    if (!vList) {
      vList = new VirtualList({
        container: listWrap,
        items: displayList,
        rowHeight: window.innerWidth >= 1400 ? 124 : 90,
        renderRow: (entry, _idx, el) => {
          var prog = host.storage.getVodProgress(entry.item.url);
          var badgeText = series ? 'EPISODES' : '▶ PLAY';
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
            openSeriesDetailScreen(host, entry.item.name, entry.item.id);
          } else {
            playVodWithResumeCheck(host, entry.item.name, entry.item.url, entry.displaySubtitle, 'MOVIES');
          }
        },
        onLongPress: (entry) => {
          var isFav = host.storage.isFavourite(entry.item.name);
          showMenu('★', entry.item.name, [
            { label: isFav ? '☆  Remove from My List' : '★  Add to My List' },
            { label: series ? '📺  Browse Seasons & Episodes' : '▶  Play Movie' }
          ]).then((choice) => {
            if (choice === 0) {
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
              if (vList) vList.refreshVisible();
              showToast(isFav ? 'Removed from My List' : 'Added to My List ★');
            } else if (choice === 1) {
              if (series) openSeriesDetailScreen(host, entry.item.name, entry.item.id);
              else playVodWithResumeCheck(host, entry.item.name, entry.item.url, entry.displaySubtitle, 'MOVIES');
            }
          });
        },
        onLeft: () => host.focusNavRail(),
        onTop: () => {
          var chip = (quickRow.querySelector('.tv-btn.active') || quickRow.firstElementChild) as HTMLElement | null;
          focusElement(chip);
        }
      });
    } else {
      vList.setItems(displayList, 0);
    }

    if (focusList && displayList.length > 0 && vList) {
      vList.focusIndex(0, true);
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

  catBtn.addEventListener('click', () => {
    showMenu(
      '☰',
      series ? 'TV Show Categories' : 'Movie Categories',
      catOptions.map((c) => ({ label: c.label, checked: c.id === currentCat }))
    ).then((idx) => {
      if (idx !== null && catOptions[idx]) {
        currentCat = catOptions[idx].id;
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
          else host.focusNavRail();
        } else if (code === TV_KEYS.RIGHT) {
          e.preventDefault();
          e.stopPropagation();
          if (qIdx < qButtons.length - 1) focusElement(qButtons[qIdx + 1] as HTMLElement);
        } else if (code === TV_KEYS.UP) {
          e.preventDefault();
          e.stopPropagation();
          focusElement(qIdx === 0 ? sortBtn : catBtn);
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
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); host.focusNavRail(); }
    else if (code === TV_KEYS.RIGHT) { e.preventDefault(); e.stopPropagation(); focusElement(catBtn); }
    else if (code === TV_KEYS.UP) { e.preventDefault(); e.stopPropagation(); focusElement(reloadBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusElement(qButtons[0] as HTMLElement); }
  });
  catBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); focusElement(sortBtn); }
    else if (code === TV_KEYS.RIGHT) { e.preventDefault(); e.stopPropagation(); focusElement(reloadBtn); }
    else if (code === TV_KEYS.UP) { e.preventDefault(); e.stopPropagation(); focusElement(reloadBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusElement((qButtons[1] || qButtons[0]) as HTMLElement); }
  });
  reloadBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) { e.preventDefault(); e.stopPropagation(); focusElement(catBtn); }
    else if (code === TV_KEYS.DOWN) { e.preventDefault(); e.stopPropagation(); focusElement(catBtn); }
  });

  reloadBtn.addEventListener('click', () => renderVodCatalogScreen(host, series, true));
  applySortAndFilter(true);
}

export async function openSeriesDetailScreen(
  host: BrowseHost,
  seriesName: string,
  seriesId: string
): Promise<void> {
  var primary = host.storage.getPrimaryXtreamSource();
  if (!primary) return;

  host.storage.updateSettings({ last_opened_series_id: seriesId, last_opened_series_name: seriesName });
  host.contentEl.innerHTML =
    '<div class="page-scroll"><div class="page-heading">' +
    escapeHtml(seriesName) +
    '</div><div class="page-subtitle" style="margin-top:10px;">Loading seasons & episodes…</div></div>';

  var detail: SeriesDetail;
  try {
    detail = await fetchSeriesDetail(primary, seriesId, seriesName);
  } catch (err) {
    host.contentEl.innerHTML =
      '<div class="page-scroll"><div class="page-heading">Could Not Load Series</div>' +
      '<div class="page-subtitle text-red" style="margin:10px 0 16px 0;">' +
      escapeHtml(err instanceof Error ? err.message : String(err)) +
      '</div><button type="button" class="tv-btn primary" id="ser-back">← Back to TV Shows</button></div>';
    var bk = document.getElementById('ser-back') as HTMLElement;
    bk.addEventListener('click', () => host.navigate('SERIES'));
    focusElement(bk);
    return;
  }

  var wrap = document.createElement('div');
  wrap.className = 'page-scroll';

  var topRow = document.createElement('div');
  topRow.className = 'controls-row';
  var backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'tv-btn';
  backBtn.textContent = '← Back to TV Shows';
  backBtn.addEventListener('click', () => host.navigate('SERIES'));
  topRow.appendChild(backBtn);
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
    escapeHtml([detail.genre, detail.rating ? '★ ' + detail.rating : ''].filter(Boolean).join(' • ')) +
    '</div><div class="text-muted" style="font-size:14px;margin-top:8px;">' +
    escapeHtml(detail.plot) +
    '</div>';
  infoRow.appendChild(metaBox);
  wrap.appendChild(infoRow);

  var seasonsRow = document.createElement('div');
  seasonsRow.className = 'controls-row';
  wrap.appendChild(seasonsRow);

  var epHost = document.createElement('div');
  wrap.appendChild(epHost);

  var activeSeason = detail.seasons[0] ? detail.seasons[0].seasonKey : '';

  var renderSeasons = () => {
    seasonsRow.innerHTML = '';
    for (var s = 0; s < detail.seasons.length; s++) {
      ((seas: (typeof detail.seasons)[0]) => {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'tv-btn' + (seas.seasonKey === activeSeason ? ' active' : '');
        b.textContent = seas.label + ' (' + seas.episodes.length + ')';
        b.addEventListener('click', () => {
          activeSeason = seas.seasonKey;
          renderSeasons();
          renderEpisodes();
        });
        seasonsRow.appendChild(b);
      })(detail.seasons[s]);
    }
  };

  var renderEpisodes = () => {
    epHost.innerHTML = '';
    var seas = detail.seasons.find((x) => x.seasonKey === activeSeason);
    if (!seas) return;
    for (var i = 0; i < seas.episodes.length; i++) {
      ((ep: (typeof seas.episodes)[0], idx: number) => {
        var prog = host.storage.getVodProgress(ep.url);
        var badgeText = '▶ PLAY';
        if (prog && prog.watched) badgeText = '✓ WATCHED';
        else if (host.storage.hasResumePoint(prog)) badgeText = '▶ ' + formatDurationMs(prog!.pos);

        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'action-row';
        row.innerHTML =
          '<div><div class="action-row-title">E' +
          ep.episodeNum +
          '  •  ' +
          escapeHtml(ep.title) +
          '</div><div class="action-row-sub">' +
          escapeHtml(ep.plot || 'Season ' + seas!.seasonKey + ' Episode ' + ep.episodeNum) +
          '</div></div><div class="action-row-badge">' +
          badgeText +
          '</div>';
        row.addEventListener('click', () => {
          var nextEp = seas!.episodes[idx + 1];
          var nextMeta = nextEp
            ? {
                seriesId: detail.seriesId,
                seriesName: detail.name,
                seasonKey: seas!.seasonKey,
                episode: nextEp
              }
            : undefined;
          playVodWithResumeCheck(
            host,
            detail.name + ' • E' + ep.episodeNum + ' ' + ep.title,
            ep.url,
            'Season ' + seas!.seasonKey + ' Episode ' + ep.episodeNum,
            'SERIES',
            nextMeta
          );
        });
        epHost.appendChild(row);
      })(seas.episodes[i], i);
    }
  };

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);
  renderSeasons();
  renderEpisodes();
  focusElement(epHost.querySelector('.action-row') as HTMLElement || backBtn);
}

export function renderFavouritesScreen(host: BrowseHost): void {
  var favs = host.storage.getFavourites();
  var desc = !!host.storage.getSettings().sort_descending;
  var items: ChannelItem[] = favs.map((f) => {
    var meta = host.storage.getFavouriteMeta(f.name);
    var liveMatch = host.liveCatalog
      ? host.liveCatalog.channels.find((c) => c.url === f.url || c.name === f.name)
      : undefined;
    return {
      name: f.name,
      category: 'My List',
      url: f.url,
      logo: (meta && meta.logoUrl) || (liveMatch && liveMatch.logo) || '',
      streamId: (meta && meta.streamId) || (liveMatch && liveMatch.streamId) || '',
      hasCatchup: !!(liveMatch && liveMatch.hasCatchup),
      epgChannelId: '',
      sourceLabel: (meta && meta.sourceLabel) || (liveMatch && liveMatch.sourceLabel) || 'Saved favourite',
      xtreamServer: liveMatch && liveMatch.xtreamServer,
      xtreamUser: liveMatch && liveMatch.xtreamUser,
      xtreamPass: liveMatch && liveMatch.xtreamPass
    };
  });

  items.sort((a, b) => {
    var cmp = compareNormalizedKeys(channelSortKey(a.name), channelSortKey(b.name));
    return desc ? -cmp : cmp;
  });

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
      : items.length + ' saved channels') +
    '</div></div><div class="guide-btn-row"><button type="button" class="tv-btn" id="fav-sort">' +
    (desc ? '↕ Z–A' : '↕ A–Z') +
    '</button></div>';
  wrap.appendChild(header);

  var listEl = document.createElement('div');
  listEl.className = 'table-list';
  wrap.appendChild(listEl);

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);

  document.getElementById('fav-sort')!.addEventListener('click', () => {
    host.storage.updateSettings({ sort_descending: !host.storage.getSettings().sort_descending });
    renderFavouritesScreen(host);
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

  var vList = new VirtualList<ChannelItem>({
    container: listEl,
    items: items,
    rowHeight: window.innerWidth >= 1400 ? 88 : 66,
    renderRow: (ch, _idx, el) => {
      var epg = ch.streamId ? host.epgCache[ch.streamId] : null;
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
      colNow.textContent = epg ? epg.now : ch.sourceLabel;
      el.appendChild(colNow);
    },
    onSelect: (ch, idx) => {
      host.playSession({
        title: ch.name,
        url: ch.url,
        subtitle: ch.sourceLabel,
        streamId: ch.streamId,
        channelList: items.map((c) => ({ name: c.name, url: c.url, streamId: c.streamId, subtitle: c.sourceLabel })),
        channelIndex: idx,
        backSection: 'FAVOURITES'
      });
    },
    onLongPress: (ch, idx) => openChannelOptionsDialog(host, ch, () => renderFavouritesScreen(host), items, idx),
    onRight: (ch, idx) => openChannelOptionsDialog(host, ch, () => renderFavouritesScreen(host), items, idx),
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

  vList.focusIndex(0, true);
}
