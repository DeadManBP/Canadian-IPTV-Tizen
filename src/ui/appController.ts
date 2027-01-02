import { clearArchiveMemoryCaches } from '../api/archive';
import { checkGitHubUpdate } from '../api/updater';
import { findOtherChannelVersions, invalidateVodRuntimeCaches } from '../api/xtream';
import { AvPlayController } from '../player/avplayController';
import { escapeHtml } from '../store/helpers';
import { AppStorage } from '../store/storage';
import {
  ChannelItem,
  EpgPair,
  FreeTvCatalog,
  NavSection,
  PlayerBackTarget,
  PlayerSession,
  ProviderLiveCatalog,
  ReleaseUpdateInfo,
  StreamVersionOption
} from '../types';
import {
  hasActiveModal,
  showConfirm,
  showFreeStreamsNoticeDialog,
  showMenu,
  showPinKeypad,
  showToast
} from './dialogs';
import { PlayerOverlay } from './playerOverlay';
import {
  focusElement,
  isBackKey,
  isMultilineTextElement,
  isTextEditingElement,
  markBackHandled,
  moveSpatialFocus,
  registerTizenKeys,
  TV_KEYS,
  wasBackJustHandled
} from './remote';
import {
  clearSavedSearchState,
  openSeriesDetailScreen,
  renderFavouritesScreen,
  renderFreeTvScreen,
  renderHomeScreen,
  renderSearchScreen,
  renderTvGuideScreen,
  renderVodCatalogScreen
} from './screensBrowse';
import { renderFreeVodScreen } from './screensFreeVod';
import { renderSettingsScreen, renderSourcesScreen } from './screensManage';

const NAV_ITEMS: Array<{ id: NavSection | '__EXIT__'; icon: string; label: string }> = [
  { id: 'HOME', icon: '⌂', label: 'Home' },
  { id: 'SEARCH', icon: '🔎', label: 'Search' },
  { id: 'GUIDE', icon: '📺', label: 'TV Guide' },
  { id: 'FREE TV', icon: '📡', label: 'Free TV' },
  { id: 'FREE VOD', icon: '🎞', label: 'Free VOD' },
  { id: 'MOVIES', icon: '🎬', label: 'Movies' },
  { id: 'SERIES', icon: '🎞', label: 'TV Shows' },
  { id: 'FAVOURITES', icon: '★', label: 'My List' },
  { id: 'PROVIDER', icon: '⊞', label: 'Sources' },
  { id: 'SETTINGS', icon: '⚙', label: 'Settings' },
  { id: '__EXIT__', icon: '⏻', label: 'Exit App' }
];

export class AppController {
  private storage: AppStorage;
  private shellEl!: HTMLElement;
  private railEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private activeSection: NavSection = 'HOME';
  private navRailHidden = false;
  private parentalUnlocked = false;
  private liveCatalog: ProviderLiveCatalog | null = null;
  private freeCatalog: FreeTvCatalog | null = null;
  private epgCache: Record<string, EpgPair> = {};
  private streamHealth: Record<string, number> = {};
  private pendingUpdate: ReleaseUpdateInfo | null = null;
  private lastPlayingUrl = '';
  private lastPlayingName = '';
  private lastSessionBackSection: PlayerBackTarget | undefined;
  private sleepEndAtMs = 0;
  private sleepLabel = '';
  private sleepTimerHandle: number | null = null;
  private lastInteractionAt = Date.now();

  private avplay: AvPlayController;
  private playerOverlay: PlayerOverlay;

  constructor(storage: AppStorage) {
    this.storage = storage;
    this.avplay = new AvPlayController({
      onStateChange: () => this.playerOverlay.onStateChange(),
      onBuffering: (active, pct) => this.playerOverlay.onBuffering(active, pct),
      onTimeUpdate: (pos, dur) => this.playerOverlay.onTimeUpdate(pos, dur),
      onCompleted: () => this.playerOverlay.onCompleted(),
      onError: (msg) => this.playerOverlay.onError(msg),
      onReconnect: (attempt, max) => this.playerOverlay.onReconnect(attempt, max)
    });
    this.playerOverlay = new PlayerOverlay({
      storage: this.storage,
      avplay: this.avplay,
      getVersionsForChannel: (n, u) => this.getVersions(n, u),
      getSleepLabel: () => this.sleepLabel,
      onOpenSleepTimer: () => this.openSleepTimerDialog(),
      onPlayChannel: (sess) => this.playSession(sess),
      onOpenGuide: (sec) => {
        this.exitPlayerToSection(sec || 'GUIDE');
      },
      onExitPlayer: () => {
        this.exitPlayerToSection(this.lastSessionBackSection);
      }
    });
  }

  public start(mountEl: HTMLElement): void {
    registerTizenKeys();
    this.buildShell(mountEl);
    this.applyScreenMargins();
    this.wireGlobalKeyHandler();
    this.startInactivityWatcher();

    var s = this.storage.getSettings();
    if (s.parental_enabled && s.parental_lock_startup && s.parental_pin) {
      showPinKeypad('Enter Parental PIN', 'Unlock Canadian IPTV to continue.').then((pin) => {
        if (pin === s.parental_pin) {
          this.parentalUnlocked = true;
          this.openStartupTarget();
        } else {
          showToast('Incorrect PIN');
          this.exitTizenApp();
        }
      });
    } else {
      this.openStartupTarget();
    }

    checkGitHubUpdate(this.storage, false)
      .then((upd) => {
        if (upd) {
          this.pendingUpdate = upd;
          showToast('Update available: v' + upd.version + ' on GitHub Releases', 4000);
          if (this.activeSection === 'HOME' && !this.playerOverlay.isActive()) {
            this.renderActiveSection(false);
          }
        }
      })
      .catch(() => undefined);
  }

  private buildShell(mountEl: HTMLElement): void {
    this.shellEl = document.createElement('div');
    this.shellEl.className = 'app-shell';

    this.railEl = document.createElement('nav');
    this.railEl.className = 'nav-rail';
    this.shellEl.appendChild(this.railEl);

    this.contentEl = document.createElement('main');
    this.contentEl.className = 'main-pane';
    this.shellEl.appendChild(this.contentEl);

    mountEl.innerHTML = '';
    mountEl.appendChild(this.shellEl);
    this.renderNavRail();
  }

  private renderNavRail(): void {
    this.railEl.className = 'nav-rail' + (this.navRailHidden ? ' hidden' : '');
    if (this.railEl.children.length > 0) {
      var existingBtns = this.railEl.querySelectorAll('[data-nav-id]');
      for (var i = 0; i < existingBtns.length; i++) {
        var b = existingBtns[i] as HTMLElement;
        b.className = 'nav-item' + (b.dataset.navId === this.activeSection ? ' active' : '');
      }
      return;
    }

    var html =
      '<div class="brand-box">' +
      '<img class="brand-mark" src="icon.png" alt="" />' +
      '<div class="brand-title-col">' +
      '<div class="brand-wordmark"><span class="white">CANADIAN</span><span class="red">IPTV</span></div>' +
      '<div class="brand-sub">SAMSUNG TIZEN TV</div>' +
      '</div></div><div class="nav-list">';

    for (var j = 0; j < NAV_ITEMS.length; j++) {
      var item = NAV_ITEMS[j];
      if (item.id === 'PROVIDER') html += '<div class="nav-divider"></div>';
      var active = item.id === this.activeSection ? ' active' : '';
      html +=
        '<button type="button" class="nav-item' +
        active +
        '" data-nav-id="' +
        item.id +
        '">' +
        '<span class="nav-icon">' +
        item.icon +
        '</span><span>' +
        escapeHtml(item.label) +
        '</span></button>';
    }
    html += '</div><div class="nav-footer"><span>v' + escapeHtml(__APP_VERSION__) + '</span><span>OK: Select</span></div>';
    this.railEl.innerHTML = html;

    var btns = this.railEl.querySelectorAll('[data-nav-id]');
    for (var k = 0; k < btns.length; k++) {
      ((btn: HTMLElement, idx: number) => {
        var id = btn.dataset.navId as NavSection | '__EXIT__';
        btn.addEventListener('click', () => {
          if (id === '__EXIT__') {
            showConfirm('⏻', 'Exit Canadian IPTV?', 'Close the app and return to Samsung Smart Hub?', 'Exit App').then((ok) => {
              if (ok) this.exitTizenApp();
            });
          } else {
            this.navigate(id);
          }
        });
        btn.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (idx < btns.length - 1) focusElement(btns[idx + 1] as HTMLElement);
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (idx > 0) focusElement(btns[idx - 1] as HTMLElement);
          } else if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            var contentFocus =
              (this.contentEl.querySelector('.cat-row.active') as HTMLElement) ||
              (this.contentEl.querySelector('.cat-row, .action-row, .tv-input, .media-row, .tv-btn') as HTMLElement | null);
            focusElement(contentFocus);
          }
        });
      })(btns[k] as HTMLElement, k);
    }
  }

  public focusNavRail(): void {
    if (this.navRailHidden) {
      this.navRailHidden = false;
      this.railEl.className = 'nav-rail';
    }
    var target =
      (this.railEl.querySelector('.nav-item.active') as HTMLElement) ||
      (this.railEl.querySelector('.nav-item') as HTMLElement);
    focusElement(target);
  }

  public applyScreenMargins(): void {
    var dp = this.storage.getSettings().screen_margin_dp || 0;
    var px = Math.round(dp * 1.4);
    this.shellEl.style.padding = px + 'px';
  }

  private openStartupTarget(): void {
    var s = this.storage.getSettings();
    if (!s.free_streams_notice_accepted) {
      showFreeStreamsNoticeDialog(!!s.include_fast_free_sources, true).then((choice) => {
        if (choice !== null) {
          this.storage.updateSettings({
            free_streams_notice_accepted: true,
            include_fast_free_sources: choice
          });
          this.freeCatalog = null;
          showToast(
            choice
              ? 'Free TV: All Open + FAST sources enabled'
              : 'Free TV: Public / FTA broadcasters only'
          );
        }
        this.proceedStartupTarget();
      });
      return;
    }
    this.proceedStartupTarget();
  }

  private proceedStartupTarget(): void {
    var s = this.storage.getSettings();
    if (s.startup_mode === 'RESUME_CHANNEL' && s.last_channel_url && s.last_channel_title) {
      var backTarget: NavSection =
        this.storage.getEnabledPlaylists().length > 0 ? 'GUIDE' : 'FREE TV';
      this.navigate(backTarget);
      this.playSession({
        title: s.last_channel_title,
        url: s.last_channel_url,
        backSection: backTarget
      });
      return;
    }
    if (s.startup_mode === 'LAST_SECTION' && s.last_section) {
      var target = s.last_section as NavSection;
      this.navigate(target);
      return;
    }
    this.navigate('HOME');
  }

  private buildBrowseHost() {
    return {
      storage: this.storage,
      contentEl: this.contentEl,
      focusNavRail: () => this.focusNavRail(),
      navigate: (s: PlayerBackTarget, o?: { forceRefresh?: boolean }) => this.navigate(s, o),
      playSession: (sess: PlayerSession) => this.playSession(sess),
      getVersions: (n: string, u: string) => this.getVersions(n, u),
      epgCache: this.epgCache,
      streamHealth: this.streamHealth,
      liveCatalog: this.liveCatalog,
      setLiveCatalog: (c: ProviderLiveCatalog) => { this.liveCatalog = c; },
      freeCatalog: this.freeCatalog,
      setFreeCatalog: (c: FreeTvCatalog) => { this.freeCatalog = c; },
      pendingUpdate: this.pendingUpdate,
      sleepLabel: this.sleepLabel,
      lastPlayingUrl: this.lastPlayingUrl,
      lastPlayingName: this.lastPlayingName
    };
  }

  public navigate(section: PlayerBackTarget, opts?: { forceRefresh?: boolean }): void {
    if (section === 'SERIES_DETAIL') {
      var st = this.storage.getSettings();
      if (st.last_opened_series_id && st.last_opened_series_name) {
        var seriesBack = st.last_opened_series_back || 'SERIES';
        this.activeSection = seriesBack;
        this.storage.updateSettings({ last_section: seriesBack });
        this.renderNavRail();
        openSeriesDetailScreen(
          this.buildBrowseHost(),
          st.last_opened_series_name,
          st.last_opened_series_id,
          true,
          seriesBack
        );
        return;
      }
      section = 'SERIES';
    }
    if (section !== 'SEARCH') {
      clearSavedSearchState();
    }
    this.activeSection = section;
    this.storage.updateSettings({ last_section: section });
    this.renderNavRail();
    this.renderActiveSection(!!(opts && opts.forceRefresh));
  }

  private renderActiveSection(forceRefresh: boolean): void {
    var browseHost = this.buildBrowseHost();

    var manageHost = {
      storage: this.storage,
      contentEl: this.contentEl,
      focusNavRail: () => this.focusNavRail(),
      navigate: (s: NavSection, o?: { forceRefresh?: boolean }) => this.navigate(s, o),
      applyScreenMargins: () => this.applyScreenMargins(),
      invalidateCatalogCaches: () => {
        this.liveCatalog = null;
        this.freeCatalog = null;
        this.epgCache = {};
        invalidateVodRuntimeCaches();
        clearArchiveMemoryCaches();
      },
      parentalUnlocked: this.parentalUnlocked,
      setParentalUnlocked: (u: boolean) => { this.parentalUnlocked = u; },
      sleepLabel: this.sleepLabel,
      openSleepTimerDialog: () => this.openSleepTimerDialog()
    };

    if (this.activeSection === 'HOME') renderHomeScreen(browseHost);
    else if (this.activeSection === 'SEARCH') renderSearchScreen(browseHost);
    else if (this.activeSection === 'GUIDE') renderTvGuideScreen(browseHost, forceRefresh);
    else if (this.activeSection === 'FREE TV') renderFreeTvScreen(browseHost, forceRefresh);
    else if (this.activeSection === 'FREE VOD') renderFreeVodScreen(browseHost, forceRefresh);
    else if (this.activeSection === 'MOVIES') renderVodCatalogScreen(browseHost, false, forceRefresh);
    else if (this.activeSection === 'SERIES') renderVodCatalogScreen(browseHost, true, forceRefresh);
    else if (this.activeSection === 'FAVOURITES') renderFavouritesScreen(browseHost);
    else if (this.activeSection === 'PROVIDER') renderSourcesScreen(manageHost);
    else if (this.activeSection === 'SETTINGS') renderSettingsScreen(manageHost);
  }

  public playSession(session: PlayerSession): void {
    this.lastPlayingUrl = session.url;
    this.lastPlayingName = session.title;
    this.lastSessionBackSection = session.backSection;
    if (!session.isVod) {
      this.storage.updateSettings({
        last_channel_title: session.title,
        last_channel_url: session.url
      });
    }
    this.shellEl.style.display = 'none';
    this.playerOverlay.start(session);
  }

  private exitPlayerToSection(targetSection?: PlayerBackTarget): void {
    this.playerOverlay.stop();
    this.shellEl.style.display = 'flex';
    if (targetSection) {
      this.navigate(targetSection);
    } else {
      this.renderActiveSection(false);
    }
  }

  public getVersions(name: string, url: string): StreamVersionOption[] {
    var pools: ChannelItem[][] = [];
    if (this.liveCatalog) pools.push(this.liveCatalog.channels);
    if (this.freeCatalog) pools.push(this.freeCatalog.channels);
    return findOtherChannelVersions(name, url, pools);
  }

  private openSleepTimerDialog(): Promise<void> {
    var labels = ['Off (No Sleep Timer)', '15 Minutes', '30 Minutes', '60 Minutes', '90 Minutes', '120 Minutes'];
    var mins = [0, 15, 30, 60, 90, 120];
    var shorts = ['', '15m', '30m', '60m', '90m', '120m'];

    return showMenu(
      '⏰',
      'Sleep Timer',
      labels.map((l, i) => ({
        label: l,
        checked: shorts[i] === this.sleepLabel && (i === 0 ? this.sleepEndAtMs <= Date.now() : true)
      }))
    ).then((idx) => {
      if (idx === null) return;
      if (this.sleepTimerHandle !== null) {
        window.clearTimeout(this.sleepTimerHandle);
        this.sleepTimerHandle = null;
      }
      if (mins[idx] <= 0) {
        this.sleepEndAtMs = 0;
        this.sleepLabel = '';
        showToast('Sleep timer off');
        return;
      }
      this.sleepEndAtMs = Date.now() + mins[idx] * 60000;
      this.sleepLabel = shorts[idx];
      showToast('Sleep timer set for ' + labels[idx]);
      this.sleepTimerHandle = window.setTimeout(() => {
        this.sleepEndAtMs = 0;
        this.sleepLabel = '';
        if (this.playerOverlay.isActive()) {
          this.exitPlayerToSection();
        }
        showToast('Sleep timer reached — playback stopped');
      }, mins[idx] * 60000);
    });
  }

  private startInactivityWatcher(): void {
    window.setInterval(() => {
      var hrs = this.storage.getSettings().inactivity_stop_hours || 0;
      if (hrs <= 0 || !this.playerOverlay.isActive()) return;
      if (Date.now() - this.lastInteractionAt >= hrs * 3600 * 1000) {
        this.exitPlayerToSection();
        showToast('Playback stopped after ' + hrs + ' hours of inactivity');
      }
    }, 60000);
  }

  private wireGlobalKeyHandler(): void {
    var handleGlobalBack = (activeEl: HTMLElement | null) => {
      var seriesBackHost = this.contentEl.querySelector('[data-series-back]') as HTMLElement | null;
      if (seriesBackHost) {
        var backTarget = (seriesBackHost.getAttribute('data-series-back') as NavSection) || 'SERIES';
        this.navigate(backTarget);
        return;
      }
      var freeSubBackBtn = this.contentEl.querySelector('[data-free-submenu-back]') as HTMLElement | null;
      if (freeSubBackBtn) {
        freeSubBackBtn.click();
        return;
      }
      if (this.contentEl.contains(activeEl) && !this.navRailHidden) {
        this.focusNavRail();
        return;
      }
      if (this.activeSection !== 'HOME') {
        this.navigate('HOME');
        return;
      }
      showConfirm('⏻', 'Exit Canadian IPTV?', 'Return to Samsung Smart Hub?', 'Exit App').then((ok) => {
        if (ok) this.exitTizenApp();
      });
    };

    // Capture phase: only intercept hardware/player/Back/shortcut keys
    window.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        this.lastInteractionAt = Date.now();
        if (hasActiveModal()) return;

        var code = e.keyCode || e.which;
        if (code === TV_KEYS.EXIT) {
          e.preventDefault();
          e.stopPropagation();
          this.exitTizenApp();
          return;
        }

        if (this.playerOverlay.isActive()) {
          if (isBackKey(e)) {
            markBackHandled();
          }
          if (this.playerOverlay.handleKey(e)) {
            e.stopPropagation();
          }
          return;
        }

        if (isBackKey(e)) {
          var activeEl = document.activeElement as HTMLElement | null;
          if (isTextEditingElement(activeEl) && code !== TV_KEYS.BACK) return;
          e.preventDefault();
          e.stopPropagation();
          markBackHandled();
          handleGlobalBack(activeEl);
          return;
        }

        if (code === TV_KEYS.SEARCH) {
          e.preventDefault();
          e.stopPropagation();
          this.navigate('SEARCH');
          return;
        }
        if (code === TV_KEYS.GUIDE || code === TV_KEYS.CH_LIST) {
          e.preventDefault();
          e.stopPropagation();
          this.navigate('GUIDE');
          return;
        }
      },
      true
    );

    // Bubble phase: fallback spatial navigation ONLY within contentEl when local handlers didn't consume key
    window.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.defaultPrevented || hasActiveModal() || this.playerOverlay.isActive()) return;
        var active = document.activeElement as HTMLElement | null;
        if (this.railEl.contains(active)) return;
        if (!active || !this.contentEl.contains(active)) {
          var codeRecover = e.keyCode || e.which;
          if (
            codeRecover === TV_KEYS.LEFT ||
            codeRecover === TV_KEYS.RIGHT ||
            codeRecover === TV_KEYS.UP ||
            codeRecover === TV_KEYS.DOWN
          ) {
            e.preventDefault();
            var fallback =
              (this.contentEl.querySelector(
                '.ch-row, .cat-row.active, .action-row, .tv-input, .media-row, .search-card, .hero-btn, .tv-btn'
              ) as HTMLElement | null) ||
              (this.railEl.querySelector('.nav-item.active, .nav-item') as HTMLElement | null);
            if (fallback) focusElement(fallback);
          }
          return;
        }

        if (isMultilineTextElement(active)) return;

        var code = e.keyCode || e.which;
        if (isTextEditingElement(active) && active.getAttribute('data-tv-search-input') !== '1') {
          // Single-line input: let Left/Right move cursor unless at text boundary; Up/Down exits input
          var textInp = active as HTMLInputElement;
          if (code === TV_KEYS.RIGHT) {
            try {
              var len = (textInp.value || '').length;
              if (typeof textInp.selectionStart === 'number' && textInp.selectionStart < len) return;
            } catch (_e) {
              return;
            }
          }
          if (code === TV_KEYS.LEFT) {
            try {
              if (typeof textInp.selectionStart === 'number' && textInp.selectionStart > 0) return;
            } catch (_e) {
              return;
            }
          }
        }

        var scopeEl =
          (active.closest('.sources-right') as HTMLElement) ||
          (active.closest('.sources-left') as HTMLElement) ||
          this.contentEl;

        if (code === TV_KEYS.LEFT) {
          e.preventDefault();
          if (!moveSpatialFocus(scopeEl, 'left')) {
            if (scopeEl.classList.contains('sources-right')) {
              var leftPaneBtn = this.contentEl.querySelector('.sources-left .action-row') as HTMLElement | null;
              if (leftPaneBtn) focusElement(leftPaneBtn);
            } else {
              this.focusNavRail();
            }
          }
        } else if (code === TV_KEYS.RIGHT) {
          e.preventDefault();
          if (!moveSpatialFocus(scopeEl, 'right') && scopeEl.classList.contains('sources-left')) {
            var rightBtn = this.contentEl.querySelector('.sources-right button, .sources-right input') as HTMLElement | null;
            if (rightBtn) focusElement(rightBtn);
          }
        } else if (code === TV_KEYS.UP) {
          e.preventDefault();
          moveSpatialFocus(scopeEl, 'up');
        } else if (code === TV_KEYS.DOWN) {
          e.preventDefault();
          moveSpatialFocus(scopeEl, 'down');
        }
      },
      false
    );

    window.addEventListener('tizenhwkey', (e: Event) => {
      var hw = e as unknown as { keyName?: string };
      if (hw && hw.keyName === 'back') {
        if (hasActiveModal() || wasBackJustHandled(350)) return;
        markBackHandled();
        if (this.playerOverlay.isActive()) {
          this.exitPlayerToSection(this.lastSessionBackSection);
        } else {
          handleGlobalBack(document.activeElement as HTMLElement | null);
        }
      }
    });
  }

  private exitTizenApp(): void {
    try {
      this.playerOverlay.stop();
    } catch (_e) {
      // ignore
    }
    try {
      if (window.tizen && window.tizen.application) {
        window.tizen.application.getCurrentApplication().exit();
      } else {
        showToast('App closed cleanly (browser preview)');
      }
    } catch (_e) {
      // ignore
    }
  }
}
