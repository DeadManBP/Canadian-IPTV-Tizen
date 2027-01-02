import {
  ARCHIVE_COLLECTIONS,
  ARCHIVE_SORT_OPTIONS,
  ArchivePlayableFile,
  ArchiveSortMode,
  ArchiveVodItem,
  clearArchiveMemoryCaches,
  fetchArchiveItemMetadata,
  formatArchiveFileMeta,
  searchArchiveVod
} from '../api/archive';
import { registerVodSubtitleHints } from '../api/opensubtitles';
import { channelInitials, escapeHtml, formatDurationMs } from '../store/helpers';
import { PlayerBackTarget, PlayerSession, SeriesEpisode } from '../types';
import { showMenu, showMessage, showToast } from './dialogs';
import { focusElement, TV_KEYS } from './remote';
import { BrowseHost, playVodWithResumeCheck } from './screensBrowse';
import { VirtualList } from './virtualList';

interface FreeVodRowEntry {
  kind: 'item' | 'load_more';
  item?: ArchiveVodItem;
}

var savedArchiveCol = 'all';
var savedArchiveSort: ArchiveSortMode = 'popular';
var savedArchiveQuery = '';
var savedArchiveFocusIdx = 0;

function formatPlayCount(n: number): string {
  if (!n || n <= 0) return '';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M plays';
  if (n >= 1000) return Math.round(n / 1000) + 'K plays';
  return n + ' plays';
}

function showArchiveNoticeDialog(): Promise<void> {
  return showMessage(
    '🎞',
    'Free VOD • Internet Archive',
    'Canadian IPTV streams Free VOD titles directly from curated Public Domain & Creative Commons / Open-Access collections at Archive.org ' +
      '(Feature Films, Sci-Fi & Horror, Film Noir, Comedy Classics, Silent Cinema, Classic Cartoons, Vintage TV, Classic Sitcoms, PD & Indie Wrestling, and Prelinger Archives).\n\n' +
      '• Compatibility: Only H.264 / MPEG4 (.mp4) files are shown for reliable TV playback.\n' +
      '• Subtitles: OpenSubtitles v3 uses each title and release year to look up matching captions.\n' +
      '• Note: Some vintage transfers are hosted across distributed Archive mirrors, so buffering or speed can vary.'
  );
}

function buildQueueFromArchiveFiles(
  metaTitle: string,
  identifier: string,
  files: ArchivePlayableFile[],
  startIdx: number,
  posterUrl: string
): PlayerSession['seriesNextEpisode'] | undefined {
  if (startIdx + 1 >= files.length) return undefined;
  var nextFile = files[startIdx + 1];
  var nextEp: SeriesEpisode = {
    id: identifier + '_' + (startIdx + 1),
    episodeNum: startIdx + 2,
    seasonKey: 'Archive',
    title: nextFile.label,
    url: nextFile.url,
    containerExtension: 'mp4',
    durationSec: nextFile.durationSec,
    plot: '',
    thumb: posterUrl
  };
  var queue = files.map((f, idx) => ({
    seasonKey: 'Archive',
    episode: {
      id: identifier + '_' + idx,
      episodeNum: idx + 1,
      seasonKey: 'Archive',
      title: metaTitle + ' • ' + f.label,
      url: f.url,
      containerExtension: 'mp4',
      durationSec: f.durationSec,
      plot: '',
      thumb: posterUrl
    }
  }));
  return {
    seriesId: 'archive_item:' + identifier,
    seriesName: metaTitle,
    seasonKey: 'Archive',
    episode: nextEp,
    queue: queue
  };
}

export async function openArchiveItemAndPlay(
  host: BrowseHost,
  title: string,
  identifier: string,
  yearHint: string,
  backSection: PlayerBackTarget
): Promise<void> {
  var cleanId = (identifier || '').replace(/^archive_item:/i, '').trim();
  if (!cleanId) {
    showMessage('🎞', title, 'Missing Internet Archive item identifier.');
    return;
  }
  showToast('Loading playable MP4 files from Archive.org…');
  try {
    var meta = await fetchArchiveItemMetadata(cleanId);
    var resolvedTitle = meta.title || title || cleanId;
    var resolvedYear = meta.year || yearHint || '';
    if (!meta.files || meta.files.length === 0) {
      showMessage(
        '🎞',
        resolvedTitle,
        'No compatible H.264 / MPEG4 (.mp4) streams were indexed for this Archive.org item.'
      );
      return;
    }

    for (var hi = 0; hi < meta.files.length; hi++) {
      registerVodSubtitleHints(meta.files[hi].url, {
        yearHint: resolvedYear,
        isSeries: meta.files.length > 1
      });
    }

    if (meta.files.length === 1) {
      var onlyFile = meta.files[0];
      var subLine =
        (resolvedYear ? resolvedYear + ' • ' : '') +
        'Internet Archive' +
        (onlyFile.sizeBytes > 0 ? ' • ' + formatArchiveFileMeta(onlyFile) : '');
      playVodWithResumeCheck(
        host,
        resolvedTitle,
        onlyFile.url,
        subLine,
        backSection,
        undefined,
        onlyFile.durationSec > 0 ? onlyFile.durationSec * 1000 : undefined
      );
      return;
    }

    var menuOpts = meta.files.map((f, idx) => {
      var prog = host.storage.getVodProgress(f.url);
      var badge = formatArchiveFileMeta(f);
      if (prog && prog.watched) badge = '✓ WATCHED' + (badge ? ' • ' + badge : '');
      else if (host.storage.hasResumePoint(prog)) {
        badge = '▶ ' + formatDurationMs(prog!.pos) + (badge ? ' • ' + badge : '');
      }
      return {
        label: idx + 1 + '. ' + f.label,
        badge: badge
      };
    });

    var picked = await showMenu(
      '🎞',
      resolvedTitle + ' (' + meta.files.length + ' files)',
      menuOpts
    );
    if (picked === null || !meta.files[picked]) return;
    var chosen = meta.files[picked];
    var playTitle = meta.files.length > 1 ? resolvedTitle + ' • ' + chosen.label : resolvedTitle;
    var nextMeta = buildQueueFromArchiveFiles(
      resolvedTitle,
      cleanId,
      meta.files,
      picked,
      meta.posterUrl
    );
    playVodWithResumeCheck(
      host,
      playTitle,
      chosen.url,
      (resolvedYear ? resolvedYear + ' • ' : '') + 'Internet Archive',
      backSection,
      nextMeta,
      chosen.durationSec > 0 ? chosen.durationSec * 1000 : undefined
    );
  } catch (err) {
    showMessage(
      '🎞',
      title,
      err instanceof Error ? err.message : 'Could not fetch Archive.org item metadata.'
    );
  }
}

export async function renderFreeVodScreen(host: BrowseHost, forceRefresh?: boolean): Promise<void> {
  if (forceRefresh) clearArchiveMemoryCaches();

  var workspace = document.createElement('div');
  workspace.className = 'guide-workspace';

  var catPane = document.createElement('div');
  catPane.className = 'cat-pane';
  catPane.innerHTML =
    '<div class="cat-header"><span class="cat-header-title">FREE VOD • ARCHIVE</span><span class="cat-row-count" id="archive-cat-count">—</span></div>' +
    '<div class="cat-list" id="archive-cat-list"></div>';
  workspace.appendChild(catPane);

  var root = document.createElement('div');
  root.className = 'guide-content';
  root.style.padding = '22px 28px';
  workspace.appendChild(root);

  var header = document.createElement('div');
  header.className = 'page-header';
  header.style.marginBottom = '10px';
  header.innerHTML =
    '<div><div class="page-section-tag">FREE VOD • INTERNET ARCHIVE</div>' +
    '<div class="page-heading">Public Domain Classics</div>' +
    '<div class="page-subtitle" id="archive-sub">Loading curated Archive.org catalogue…</div></div>' +
    '<div class="guide-btn-row">' +
    '<button type="button" class="tv-btn" id="archive-sort-btn"></button>' +
    '<button type="button" class="tv-btn muted" id="archive-notice-btn">ⓘ Info</button>' +
    '<button type="button" class="tv-btn muted" id="archive-reload-btn">↻ Refresh</button>' +
    '</div>';
  root.appendChild(header);

  var searchForm = document.createElement('form');
  searchForm.className = 'controls-row';
  searchForm.action = '#';
  searchForm.style.marginBottom = '8px';

  var searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'tv-input';
  searchInput.placeholder = 'Search Archive.org titles (e.g. Chaplin, Lucy, Hillbillies, Wrestling)…';
  searchInput.value = savedArchiveQuery;
  searchInput.style.flex = '1';

  var searchBtn = document.createElement('button');
  searchBtn.type = 'submit';
  searchBtn.className = 'tv-btn primary';
  searchBtn.textContent = '🔎 Search';

  var clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'tv-btn';
  clearBtn.textContent = '✕ Clear';

  searchForm.appendChild(searchInput);
  searchForm.appendChild(searchBtn);
  searchForm.appendChild(clearBtn);
  root.appendChild(searchForm);

  var quickRow = document.createElement('div');
  quickRow.className = 'controls-row';
  for (var qi = 0; qi < ARCHIVE_SORT_OPTIONS.length; qi++) {
    var qBtn = document.createElement('button');
    qBtn.type = 'button';
    qBtn.className = 'tv-btn';
    qBtn.dataset.archSort = ARCHIVE_SORT_OPTIONS[qi].key;
    qBtn.textContent = ARCHIVE_SORT_OPTIONS[qi].label;
    quickRow.appendChild(qBtn);
  }
  root.appendChild(quickRow);

  var listWrap = document.createElement('div');
  listWrap.className = 'table-list';
  listWrap.style.marginTop = '8px';
  root.appendChild(listWrap);

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(workspace);

  var catListEl = document.getElementById('archive-cat-list')!;
  var catCountEl = document.getElementById('archive-cat-count')!;
  var subEl = document.getElementById('archive-sub')!;
  var sortBtn = document.getElementById('archive-sort-btn')!;
  var noticeBtn = document.getElementById('archive-notice-btn')!;
  var reloadBtn = document.getElementById('archive-reload-btn')!;

  var loadedItems: ArchiveVodItem[] = [];
  var totalFound = 0;
  var requestSeq = 0;
  var vList: VirtualList<FreeVodRowEntry> | null = null;
  var displayRows: FreeVodRowEntry[] = [];

  var getSavedArchiveItems = (): ArchiveVodItem[] => {
    var favs = host.storage.getFavourites();
    var qLow = savedArchiveQuery.trim().toLowerCase();
    var out: ArchiveVodItem[] = [];
    for (var fi = 0; fi < favs.length; fi++) {
      var f = favs[fi];
      var meta = host.storage.getFavouriteMeta(f.name);
      if (
        f.url.indexOf('archive_item:') !== 0 &&
        !(meta && meta.sourceLabel && meta.sourceLabel.toLowerCase().indexOf('free vod') !== -1)
      ) {
        continue;
      }
      var id = f.url.replace(/^archive_item:/i, '').trim();
      var yr = (meta && meta.streamId) || '';
      if (qLow && f.name.toLowerCase().indexOf(qLow) === -1 && id.toLowerCase().indexOf(qLow) === -1) {
        continue;
      }
      out.push({
        identifier: id,
        title: f.name,
        year: yr,
        description: 'Saved to My List from Free VOD (Internet Archive)',
        creator: '',
        downloads: 0,
        avgRating: 0,
        collectionLabel: 'Saved Free VOD',
        posterUrl: (meta && meta.logoUrl) || 'https://archive.org/services/img/' + encodeURIComponent(id)
      });
    }
    return out;
  };

  var sortLabelFor = (mode: ArchiveSortMode): string => {
    for (var i = 0; i < ARCHIVE_SORT_OPTIONS.length; i++) {
      if (ARCHIVE_SORT_OPTIONS[i].key === mode) return ARCHIVE_SORT_OPTIONS[i].label;
    }
    return 'Most Downloaded';
  };

  var colLabelFor = (cid: string): string => {
    if (cid === '__FAV__') return '★ My List (Saved Free VOD)';
    for (var i = 0; i < ARCHIVE_COLLECTIONS.length; i++) {
      if (ARCHIVE_COLLECTIONS[i].id === cid) return ARCHIVE_COLLECTIONS[i].label.replace(/\s+/g, ' ');
    }
    return 'All Classics';
  };

  var focusActiveCategory = () => {
    var active = (catListEl.querySelector('.cat-row.active') ||
      catListEl.querySelector('.cat-row')) as HTMLElement | null;
    focusElement(active);
  };

  var renderCategories = () => {
    catListEl.innerHTML = '';
    var savedCount = getSavedArchiveItems().length;
    var entries: Array<{ id: string; name: string; count: string }> = [
      { id: '__FAV__', name: '★  My List (Free VOD)', count: String(savedCount) }
    ];
    for (var i = 0; i < ARCHIVE_COLLECTIONS.length; i++) {
      entries.push({
        id: ARCHIVE_COLLECTIONS[i].id,
        name: ARCHIVE_COLLECTIONS[i].label,
        count: ARCHIVE_COLLECTIONS[i].id === savedArchiveCol && totalFound > 0 ? String(totalFound) : ''
      });
    }

    var btns: HTMLElement[] = [];
    for (var idx = 0; idx < entries.length; idx++) {
      ((entry: (typeof entries)[0], cIdx: number) => {
        var cBtn = document.createElement('button');
        cBtn.type = 'button';
        cBtn.className = 'cat-row' + (entry.id === savedArchiveCol ? ' active' : '');
        cBtn.innerHTML =
          '<span class="cat-name">' +
          escapeHtml(entry.name) +
          '</span>' +
          (entry.count ? '<span class="cat-count">' + escapeHtml(entry.count) + '</span>' : '');
        cBtn.addEventListener('click', () => {
          savedArchiveCol = entry.id;
          savedArchiveFocusIdx = 0;
          fetchAndRender(false, false);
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
            if (vList && displayRows.length > 0) vList.focusIndex(vList.getFocusedIndex(), true);
            else focusElement(searchInput);
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (cIdx > 0) focusElement(btns[cIdx - 1]);
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (cIdx < btns.length - 1) focusElement(btns[cIdx + 1]);
          }
        });
        btns.push(cBtn);
        catListEl.appendChild(cBtn);
      })(entries[idx], idx);
    }
  };

  var syncHeader = () => {
    sortBtn.textContent = '↕  Sort: ' + sortLabelFor(savedArchiveSort) + ' ▾';
    var qEls = quickRow.querySelectorAll('[data-arch-sort]');
    for (var i = 0; i < qEls.length; i++) {
      var b = qEls[i] as HTMLElement;
      b.className = 'tv-btn' + (b.dataset.archSort === savedArchiveSort ? ' active' : '');
    }
    var countText = savedArchiveCol === '__FAV__' ? String(loadedItems.length) : totalFound > 0 ? String(totalFound) : String(loadedItems.length);
    catCountEl.textContent = countText;
    subEl.textContent =
      loadedItems.length +
      (totalFound > loadedItems.length ? ' of ' + totalFound : '') +
      ' titles • ' +
      colLabelFor(savedArchiveCol) +
      ' • ' +
      sortLabelFor(savedArchiveSort);
  };

  var toggleFavouriteArchive = (item: ArchiveVodItem) => {
    var wasFav = host.storage.isFavourite(item.title);
    host.storage.setFavourite(
      item.title,
      'archive_item:' + item.identifier,
      {
        logoUrl: item.posterUrl,
        streamId: item.year || '',
        sourceLabel: 'Free VOD'
      },
      !wasFav
    );
    showToast(wasFav ? 'Removed from My List' : 'Added to My List ★');
    if (savedArchiveCol === '__FAV__') {
      loadedItems = getSavedArchiveItems();
      totalFound = loadedItems.length;
      rebuildVirtualList(true);
    } else if (vList) {
      vList.refreshVisible();
    }
    renderCategories();
  };

  var openItemOptions = (item: ArchiveVodItem) => {
    var isFav = host.storage.isFavourite(item.title);
    showMenu('🎞', item.title + (item.year ? ' (' + item.year + ')' : ''), [
      { label: '▶  Play / Select Video Files' },
      { label: isFav ? '☆  Remove from My List' : '★  Add to My List' },
      { label: 'ⓘ  Synopsis & Archive Details' }
    ]).then((choice) => {
      if (choice === 0) {
        openArchiveItemAndPlay(host, item.title, item.identifier, item.year, 'FREE VOD');
      } else if (choice === 1) {
        toggleFavouriteArchive(item);
      } else if (choice === 2) {
        var metaLines: string[] = [];
        if (item.year) metaLines.push('Year: ' + item.year);
        if (item.collectionLabel) metaLines.push('Collection: ' + item.collectionLabel);
        if (item.creator) metaLines.push('Creator: ' + item.creator);
        if (item.downloads > 0) metaLines.push('Downloads: ' + item.downloads.toLocaleString());
        if (item.avgRating > 0) metaLines.push('Archive Rating: ★ ' + item.avgRating.toFixed(1));
        metaLines.push('Item ID: ' + item.identifier);
        metaLines.push('');
        metaLines.push(item.description || 'Public domain / open-access media hosted by Archive.org.');
        showMessage('ⓘ', item.title, metaLines.join('\n'));
      }
    });
  };

  var rebuildVirtualList = (preserveFocus: boolean) => {
    displayRows = [];
    for (var i = 0; i < loadedItems.length; i++) {
      displayRows.push({ kind: 'item', item: loadedItems[i] });
    }
    if (savedArchiveCol !== '__FAV__' && loadedItems.length < totalFound) {
      displayRows.push({ kind: 'load_more' });
    }

    syncHeader();

    if (displayRows.length === 0) {
      vList = null;
      listWrap.innerHTML =
        '<div class="page-subtitle" style="padding:20px 8px;">' +
        (savedArchiveCol === '__FAV__'
          ? 'No Free VOD titles saved in My List yet. Hold OK or press ▸ on any film to add it.'
          : 'No matching Internet Archive titles found. Try another keyword or collection.') +
        '</div>';
      focusActiveCategory();
      return;
    }

    var startIdx = Math.min(Math.max(0, savedArchiveFocusIdx), displayRows.length - 1);
    if (!vList) {
      vList = new VirtualList<FreeVodRowEntry>({
        container: listWrap,
        items: displayRows,
        rowHeight: window.innerWidth >= 1400 ? 124 : 90,
        initialIndex: startIdx,
        renderRow: (entry, _idx, el) => {
          if (entry.kind === 'load_more') {
            el.className = 'media-row';
            el.style.marginBottom = '0';
            el.innerHTML =
              '<div class="media-info"><div class="media-title">⬇  Load More Free VOD Titles</div>' +
              '<div class="media-sub">Showing ' +
              loadedItems.length +
              ' of ' +
              totalFound +
              ' matching Internet Archive items</div></div>' +
              '<div class="action-row-badge">+60 MORE</div>';
            return;
          }
          var item = entry.item!;
          var isFav = host.storage.isFavourite(item.title);
          el.className = 'media-row';
          el.style.marginBottom = '0';
          el.innerHTML = '';

          var poster = document.createElement('div');
          poster.className = 'media-poster';
          poster.textContent = channelInitials(item.title);
          if (item.posterUrl) {
            var img = document.createElement('img');
            img.alt = '';
            img.loading = 'lazy';
            img.src = item.posterUrl;
            img.onerror = () => {
              if (img.parentNode) img.parentNode.removeChild(img);
            };
            img.onload = () => {
              poster.textContent = '';
              poster.appendChild(img);
            };
          }
          el.appendChild(poster);

          var subParts: string[] = [];
          if (item.year) subParts.push(item.year);
          if (item.collectionLabel) subParts.push(item.collectionLabel);
          if (item.avgRating > 0) subParts.push('★ ' + item.avgRating.toFixed(1));
          var plays = formatPlayCount(item.downloads);
          if (plays) subParts.push(plays);
          if (item.description) {
            subParts.push(item.description.length > 90 ? item.description.substring(0, 87) + '…' : item.description);
          }

          var info = document.createElement('div');
          info.className = 'media-info';
          info.innerHTML =
            '<div class="media-title">' +
            escapeHtml(item.title + (item.year && item.title.indexOf(item.year) === -1 ? ' (' + item.year + ')' : '') + (isFav ? '  ★' : '')) +
            '</div><div class="media-sub">' +
            escapeHtml(subParts.join(' • ')) +
            '</div>';
          el.appendChild(info);

          var badge = document.createElement('div');
          badge.className = 'action-row-badge';
          badge.textContent = '▶ WATCH';
          el.appendChild(badge);
        },
        onSelect: (entry, idx) => {
          savedArchiveFocusIdx = idx;
          if (entry.kind === 'load_more') {
            fetchAndRender(true, false);
            return;
          }
          if (entry.item) {
            openArchiveItemAndPlay(host, entry.item.title, entry.item.identifier, entry.item.year, 'FREE VOD');
          }
        },
        onLongPress: (entry, idx) => {
          savedArchiveFocusIdx = idx;
          if (entry.item) openItemOptions(entry.item);
        },
        onRight: (entry, idx) => {
          savedArchiveFocusIdx = idx;
          if (entry.item) openItemOptions(entry.item);
        },
        onLeft: () => focusActiveCategory(),
        onTop: () => {
          var chip = (quickRow.querySelector('.tv-btn.active') || quickRow.firstElementChild) as HTMLElement | null;
          focusElement(chip);
        }
      });
    } else {
      vList.setItems(displayRows, preserveFocus ? Math.min(vList.getFocusedIndex(), displayRows.length - 1) : startIdx);
    }
  };

  var fetchAndRender = async (appendPage: boolean, forceNet: boolean) => {
    var seq = ++requestSeq;
    renderCategories();
    if (savedArchiveCol === '__FAV__') {
      loadedItems = getSavedArchiveItems();
      totalFound = loadedItems.length;
      rebuildVirtualList(false);
      return;
    }

    if (!appendPage) {
      subEl.textContent = 'Loading Internet Archive (' + colLabelFor(savedArchiveCol) + ')…';
    } else {
      showToast('Loading more Archive.org titles…');
    }

    try {
      var offset = appendPage ? loadedItems.length : 0;
      var res = await searchArchiveVod(
        host.storage,
        savedArchiveCol,
        savedArchiveSort,
        savedArchiveQuery,
        offset,
        60,
        forceNet
      );
      if (seq !== requestSeq || !host.contentEl.contains(workspace)) return;
      if (appendPage) {
        var seen: Record<string, boolean> = {};
        for (var k = 0; k < loadedItems.length; k++) seen[loadedItems[k].identifier] = true;
        for (var m = 0; m < res.items.length; m++) {
          if (!seen[res.items[m].identifier]) {
            seen[res.items[m].identifier] = true;
            loadedItems.push(res.items[m]);
          }
        }
      } else {
        loadedItems = res.items.slice();
      }
      totalFound = res.numFound;
      rebuildVirtualList(appendPage);
    } catch (err) {
      if (seq !== requestSeq || !host.contentEl.contains(workspace)) return;
      subEl.textContent =
        'Archive.org error: ' + (err instanceof Error ? err.message : String(err));
      showToast('Could not reach Archive.org');
    }
  };

  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    savedArchiveQuery = searchInput.value.trim();
    savedArchiveFocusIdx = 0;
    fetchAndRender(false, false);
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    savedArchiveQuery = '';
    savedArchiveFocusIdx = 0;
    fetchAndRender(false, false);
  });
  noticeBtn.addEventListener('click', () => {
    showArchiveNoticeDialog();
  });
  reloadBtn.addEventListener('click', () => {
    fetchAndRender(false, true);
  });
  sortBtn.addEventListener('click', () => {
    showMenu(
      '↕',
      'Sort Free VOD (Archive.org)',
      ARCHIVE_SORT_OPTIONS.map((o) => ({ label: o.label, checked: o.key === savedArchiveSort }))
    ).then((idx) => {
      if (idx !== null && ARCHIVE_SORT_OPTIONS[idx]) {
        savedArchiveSort = ARCHIVE_SORT_OPTIONS[idx].key;
        savedArchiveFocusIdx = 0;
        fetchAndRender(false, false);
      }
    });
  });

  var qBtns = quickRow.querySelectorAll('[data-arch-sort]');
  for (var qb = 0; qb < qBtns.length; qb++) {
    ((btnEl: HTMLElement, qIdx: number) => {
      btnEl.addEventListener('click', () => {
        savedArchiveSort = btnEl.dataset.archSort as ArchiveSortMode;
        savedArchiveFocusIdx = 0;
        fetchAndRender(false, false);
      });
      btnEl.addEventListener('keydown', (e: KeyboardEvent) => {
        var code = e.keyCode || e.which;
        if (code === TV_KEYS.LEFT) {
          e.preventDefault();
          e.stopPropagation();
          if (qIdx > 0) focusElement(qBtns[qIdx - 1] as HTMLElement);
          else focusActiveCategory();
        } else if (code === TV_KEYS.RIGHT) {
          e.preventDefault();
          e.stopPropagation();
          if (qIdx < qBtns.length - 1) focusElement(qBtns[qIdx + 1] as HTMLElement);
        } else if (code === TV_KEYS.UP) {
          e.preventDefault();
          e.stopPropagation();
          focusElement(searchInput);
        } else if (code === TV_KEYS.DOWN) {
          e.preventDefault();
          e.stopPropagation();
          if (vList && displayRows.length > 0) vList.focusIndex(vList.getFocusedIndex(), true);
        }
      });
    })(qBtns[qb] as HTMLElement, qb);
  }

  searchInput.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT && (searchInput.selectionStart || 0) === 0) {
      e.preventDefault();
      e.stopPropagation();
      focusActiveCategory();
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(qBtns[0] as HTMLElement);
    } else if (code === TV_KEYS.UP) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(sortBtn);
    }
  });
  searchBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(searchInput);
    } else if (code === TV_KEYS.RIGHT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(clearBtn);
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(qBtns[0] as HTMLElement);
    }
  });
  clearBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(searchBtn);
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(qBtns[0] as HTMLElement);
    }
  });
  sortBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      e.stopPropagation();
      focusActiveCategory();
    } else if (code === TV_KEYS.RIGHT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(noticeBtn);
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(searchInput);
    }
  });
  noticeBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(sortBtn);
    } else if (code === TV_KEYS.RIGHT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(reloadBtn);
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(searchInput);
    }
  });
  reloadBtn.addEventListener('keydown', (e: KeyboardEvent) => {
    var code = e.keyCode || e.which;
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(noticeBtn);
    } else if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      e.stopPropagation();
      focusElement(searchInput);
    }
  });

  await fetchAndRender(false, !!forceRefresh);
  var loadedList = vList as VirtualList<FreeVodRowEntry> | null;
  if (loadedList && displayRows.length > 0 && host.contentEl.contains(workspace)) {
    loadedList.focusIndex(Math.min(savedArchiveFocusIdx, displayRows.length - 1), true);
  }
}
