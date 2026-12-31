import {
  fetchAndParseSubtitleCues,
  findActiveSubtitleText,
  formatSyncOffsetLabel,
  getLanguageLabel,
  getVodSubtitleHints,
  matchesPreferredLanguage,
  OpenSubEntry,
  OpenSubSearchBundle,
  parseSubtitleVideoContext,
  searchOpenSubtitles,
  SUB_LANG_OPTIONS,
  SUB_SIZE_VALUES,
  SUB_STYLE_LABELS,
  SubtitleCue,
  subtitleStyleClassName,
  subtitleTextSizeCssPx,
  SubtitleVideoContext
} from '../api/opensubtitles';
import { invalidateSeriesDetailCache } from '../api/xtream';
import { AvPlayController } from '../player/avplayController';
import { escapeHtml, formatDurationMs, normalizeServerUrl, rewriteLiveOutputFormat } from '../store/helpers';
import { AppStorage } from '../store/storage';
import {
  PlayerBackTarget,
  PlayerSession,
  PlaylistSource,
  RecentChannelItem,
  StreamVersionOption,
  SubtitleStyleMode
} from '../types';
import { openCustomModal, showChoiceDialog, showMenu, showMessage, showToast } from './dialogs';
import { focusElement, isBackKey, moveSpatialFocus, TV_KEYS } from './remote';

export interface PlayerHostDeps {
  storage: AppStorage;
  avplay: AvPlayController;
  getVersionsForChannel: (name: string, url: string) => StreamVersionOption[];
  getSleepLabel: () => string;
  onOpenSleepTimer: () => Promise<void>;
  onPlayChannel: (session: PlayerSession) => void;
  onOpenGuide: (backSection?: PlayerBackTarget) => void;
  onExitPlayer: () => void;
}

export class PlayerOverlay {
  private deps: PlayerHostDeps;
  private root: HTMLElement;
  private overlayEl: HTMLElement;
  private subtitlesEl: HTMLElement;
  private clockEl: HTMLElement;
  private bufferingEl: HTMLElement;
  private statsEl: HTMLElement;
  private errorEl: HTMLElement;
  private session: PlayerSession | null = null;
  private overlayVisible = false;
  private statsVisible = false;
  private autoHideTimer: number | null = null;
  private clockTimer: number | null = null;
  private progressSaveAt = 0;
  private completedSessionUrl = '';
  private activeExternalSub: { entry: OpenSubEntry; cues: SubtitleCue[]; offsetMs: number; url: string } | null = null;
  private lastOpenSubBundle: OpenSubSearchBundle | null = null;
  private lastOpenSubBundleUrl = '';
  private lastOpenSubQueryOverride: SubtitleVideoContext | null = null;
  private lastOpenSubQueryOverrideUrl = '';
  private lastRenderedCueHtml = '';

  constructor(deps: PlayerHostDeps) {
    this.deps = deps;
    this.root = document.createElement('div');
    this.root.className = 'player-root';
    this.root.style.display = 'none';

    this.clockEl = document.createElement('div');
    this.clockEl.className = 'player-clock-corner';
    this.root.appendChild(this.clockEl);

    this.bufferingEl = document.createElement('div');
    this.bufferingEl.className = 'player-buffering';
    this.bufferingEl.style.display = 'none';
    this.root.appendChild(this.bufferingEl);

    this.statsEl = document.createElement('pre');
    this.statsEl.className = 'player-stats-hud';
    this.statsEl.style.display = 'none';
    this.root.appendChild(this.statsEl);

    this.errorEl = document.createElement('div');
    this.errorEl.className = 'player-error-box';
    this.errorEl.style.display = 'none';
    this.root.appendChild(this.errorEl);

    this.subtitlesEl = document.createElement('div');
    this.subtitlesEl.className = 'player-subtitles overlay-open';
    this.subtitlesEl.style.display = 'none';
    this.root.appendChild(this.subtitlesEl);

    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'player-overlay';
    this.overlayEl.style.display = 'none';
    this.root.appendChild(this.overlayEl);

    document.body.appendChild(this.root);
  }

  public isActive(): boolean {
    return this.session !== null;
  }

  public start(session: PlayerSession): void {
    if (!this.activeExternalSub || this.activeExternalSub.url !== session.url) {
      this.activeExternalSub = null;
    }
    this.lastRenderedCueHtml = '';
    this.subtitlesEl.innerHTML = '';
    this.subtitlesEl.style.display = 'none';
    this.session = session;
    this.completedSessionUrl = '';
    this.progressSaveAt = 0;
    this.root.style.display = 'block';
    this.bufferingEl.style.display = 'none';
    this.errorEl.style.display = 'none';
    this.statsEl.style.display = 'none';
    this.statsVisible = false;
    this.overlayVisible = true;
    this.overlayEl.style.display = 'block';
    this.applySubtitleStyleCss();

    if (session.title && session.url && !session.isVod) {
      this.deps.storage.pushRecentChannel(session.title, session.url);
    }

    this.syncClock();
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = window.setInterval(() => {
      this.syncClock();
      if (this.statsVisible) {
        this.statsEl.textContent = this.deps.avplay.getStatsSummary();
      }
    }, 1000);

    var useCompat =
      typeof session.compatMode === 'boolean'
        ? session.compatMode
        : !!this.deps.storage.getSettings().default_compat_decoder;

    this.renderOverlay();
    this.deps.avplay.open(session.url, session.resumePosMs || 0, useCompat);
    focusElement(this.overlayEl.querySelector('[data-hud="menu"]') as HTMLElement);
    this.resetAutoHide();
  }

  public stop(): void {
    if (!this.session) return;
    this.saveCurrentProgress();
    this.deps.avplay.close();
    this.session = null;
    this.completedSessionUrl = '';
    this.overlayVisible = false;
    this.lastRenderedCueHtml = '';
    this.subtitlesEl.innerHTML = '';
    this.subtitlesEl.style.display = 'none';
    this.root.style.display = 'none';
    this.clearAutoHide();
    if (this.clockTimer !== null) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
  }

  public onBuffering(active: boolean, percent?: number): void {
    if (!this.session) return;
    if (active) {
      this.bufferingEl.textContent =
        percent && percent > 0 && percent < 100
          ? 'Buffering… ' + percent + '%'
          : 'Buffering…';
      this.bufferingEl.style.display = 'block';
    } else {
      this.bufferingEl.style.display = 'none';
    }
  }

  public onReconnect(attempt: number, maxAttempts: number): void {
    if (!this.session) return;
    this.bufferingEl.textContent = 'Reconnecting (' + attempt + '/' + maxAttempts + ')…';
    this.bufferingEl.style.display = 'block';
  }

  public onStateChange(): void {
    if (this.overlayVisible) this.renderOverlay();
    if (this.statsVisible) this.statsEl.textContent = this.deps.avplay.getStatsSummary();
  }

  public onTimeUpdate(posMs: number, durMs: number): void {
    if (!this.session) return;
    this.syncSubtitleCueAt(posMs);
    if (Date.now() - this.progressSaveAt > 5000) {
      this.progressSaveAt = Date.now();
      this.saveCurrentProgress();
    }
    if (this.overlayVisible) {
      var fill = this.overlayEl.querySelector('.player-progress-fill') as HTMLElement | null;
      var curEl = this.overlayEl.querySelector('.player-time-cur') as HTMLElement | null;
      var totEl = this.overlayEl.querySelector('.player-time-tot') as HTMLElement | null;
      if (curEl) curEl.textContent = formatDurationMs(posMs);
      if (totEl) totEl.textContent = durMs > 0 ? formatDurationMs(durMs) : 'LIVE';
      if (fill && durMs > 0) {
        var pct = Math.max(0, Math.min(100, (posMs / durMs) * 100));
        fill.style.width = pct.toFixed(1) + '%';
      }
    }
    if (this.statsVisible) {
      this.statsEl.textContent = this.deps.avplay.getStatsSummary();
    }
  }

  private applySubtitleStyleCss(): void {
    var settings = this.deps.storage.getSettings();
    var is720p = typeof window !== 'undefined' && window.innerWidth < 1400;
    var sizePx = subtitleTextSizeCssPx(settings.sub_text_sp || 24, is720p);
    var marginDp = Math.max(0, settings.screen_margin_dp || 0);
    var baseBottom = this.overlayVisible ? (is720p ? 175 : 245) : (is720p ? 46 : 68);
    this.subtitlesEl.style.fontSize = sizePx + 'px';
    this.subtitlesEl.style.bottom = baseBottom + marginDp + 'px';
    this.lastRenderedCueHtml = '__STYLE_DIRTY__';
    this.syncSubtitleCueAt(this.deps.avplay.getPositionMs());
  }

  private syncSubtitleCueAt(posMs: number): void {
    if (!this.session || !this.activeExternalSub || this.activeExternalSub.url !== this.session.url) {
      if (this.lastRenderedCueHtml !== '') {
        this.lastRenderedCueHtml = '';
        this.subtitlesEl.innerHTML = '';
        this.subtitlesEl.style.display = 'none';
      }
      return;
    }
    var txt = findActiveSubtitleText(this.activeExternalSub.cues, posMs, this.activeExternalSub.offsetMs);
    if (!txt) {
      if (this.lastRenderedCueHtml !== '') {
        this.lastRenderedCueHtml = '';
        this.subtitlesEl.innerHTML = '';
        this.subtitlesEl.style.display = 'none';
      }
      return;
    }
    var styleMode = (this.deps.storage.getSettings().sub_style_mode || 0) as SubtitleStyleMode;
    var styleCls = subtitleStyleClassName(styleMode);
    var nextHtml =
      '<div class="player-subtitles-line ' +
      styleCls +
      '">' +
      escapeHtml(txt).replace(/\n/g, '<br>') +
      '</div>';
    if (nextHtml !== this.lastRenderedCueHtml) {
      this.lastRenderedCueHtml = nextHtml;
      this.subtitlesEl.innerHTML = nextHtml;
      this.subtitlesEl.style.display = 'block';
    }
  }

  public onCompleted(): void {
    if (!this.session) return;
    var finishedSess = this.session;
    this.completedSessionUrl = finishedSess.url;
    if (finishedSess.isVod) {
      var curDur = this.deps.avplay.getDurationMs();
      var curPos = this.deps.avplay.getPositionMs();
      var knownDur = Math.max(curDur, curPos, finishedSess.expectedDurMs || 0, 60000);
      this.deps.storage.markVodWatched(finishedSess.url, true, knownDur);
    }
    this.advanceSeriesEpisode(finishedSess);
  }

  private skipToNextEpisode(): void {
    if (!this.session) return;
    var sess = this.session;
    if (sess.isVod) {
      var curDur = Math.max(this.deps.avplay.getDurationMs(), sess.expectedDurMs || 0);
      var curPos = this.deps.avplay.getPositionMs();
      if (curDur > 0 && curPos >= curDur * 0.85) {
        this.completedSessionUrl = sess.url;
        this.deps.storage.markVodWatched(sess.url, true, curDur);
      } else {
        this.saveCurrentProgress();
      }
    }
    this.advanceSeriesEpisode(sess);
  }

  private advanceSeriesEpisode(finishedSess: PlayerSession): void {
    if (finishedSess.seriesNextEpisode) {
      var meta = finishedSess.seriesNextEpisode;
      var queue = meta.queue;
      var nextQueueIdx = typeof meta.queueIndex === 'number' ? meta.queueIndex + 1 : 0;
      var following =
        queue && queue[nextQueueIdx]
          ? {
              seriesId: meta.seriesId,
              seriesName: meta.seriesName,
              seasonKey: queue[nextQueueIdx].seasonKey,
              episode: queue[nextQueueIdx].episode,
              queue: queue,
              queueIndex: nextQueueIdx
            }
          : undefined;

      this.deps.storage.updateSettings({
        last_opened_series_id: meta.seriesId,
        last_opened_series_name: meta.seriesName,
        last_opened_series_season: meta.seasonKey
      });

      showToast(
        'Up Next: S' + meta.seasonKey + 'E' + meta.episode.episodeNum + ' ' + meta.episode.title
      );

      this.deps.onPlayChannel({
        title:
          meta.seriesName +
          ' • S' +
          meta.seasonKey +
          'E' +
          meta.episode.episodeNum +
          ' ' +
          meta.episode.title,
        url: meta.episode.url,
        subtitle: 'Season ' + meta.seasonKey + ' Episode ' + meta.episode.episodeNum,
        isVod: true,
        resumePosMs: 0,
        expectedDurMs: (meta.episode.durationSec || 0) * 1000,
        backSection: 'SERIES_DETAIL',
        seriesNextEpisode: following
      });
      return;
    }
    document.body.classList.add('player-active');
    showToast(finishedSess.isVod ? 'Marked Watched ✓' : 'Playback completed');
    this.showOverlay(true);
  }

  public onError(message: string): void {
    if (!this.session) return;
    if (this.session.backSection === 'SERIES_DETAIL' || this.session.seriesNextEpisode) {
      var sid =
        (this.session.seriesNextEpisode && this.session.seriesNextEpisode.seriesId) ||
        this.deps.storage.getSettings().last_opened_series_id ||
        undefined;
      invalidateSeriesDetailCache(sid);
    }
    var backLabel =
      this.session.backSection === 'SERIES_DETAIL' ? '← Back to Episodes' : '← Back to Listing';
    this.errorEl.style.display = 'block';
    this.errorEl.innerHTML =
      '<div style="font-size:28px;font-weight:800;color:#dc303a;margin-bottom:10px;">Playback Issue</div>' +
      '<div style="font-size:20px;color:#f5f7fa;margin-bottom:18px;">' +
      escapeHtml(message) +
      '</div>' +
      '<div class="inline-btn-group">' +
      '<button type="button" class="tv-btn primary" data-err-act="retry">↻ Retry Stream</button>' +
      '<button type="button" class="tv-btn" data-err-act="alt">🛡 Compatibility / Switch Format</button>' +
      '<button type="button" class="tv-btn" data-err-act="back">' +
      escapeHtml(backLabel) +
      '</button>' +
      '</div>';

    var retryBtn = this.errorEl.querySelector('[data-err-act="retry"]') as HTMLElement;
    var altBtn = this.errorEl.querySelector('[data-err-act="alt"]') as HTMLElement;
    var backBtn = this.errorEl.querySelector('[data-err-act="back"]') as HTMLElement;

    retryBtn.addEventListener('click', () => {
      if (!this.session) return;
      this.errorEl.style.display = 'none';
      var retrySession = this.session;
      if (retrySession.isVod) {
        var curPos = this.deps.avplay.getPositionMs();
        var bestPos = curPos > 5000 ? curPos : retrySession.resumePosMs || 0;
        if (bestPos !== (retrySession.resumePosMs || 0)) {
          retrySession = Object.assign({}, retrySession, { resumePosMs: bestPos });
        }
      }
      this.start(retrySession);
    });
    altBtn.addEventListener('click', () => {
      this.errorEl.style.display = 'none';
      this.openDecoderDialog();
    });
    backBtn.addEventListener('click', () => {
      this.errorEl.style.display = 'none';
      this.deps.onExitPlayer();
    });
    focusElement(retryBtn);
  }

  private saveCurrentProgress(): void {
    if (!this.session || !this.session.isVod) return;
    if (this.completedSessionUrl === this.session.url || this.deps.avplay.hasCompletedPlayback()) {
      return;
    }
    var pos = this.deps.avplay.getPositionMs();
    var dur = Math.max(this.deps.avplay.getDurationMs(), this.session.expectedDurMs || 0);
    if (pos >= 5000) {
      this.deps.storage.saveVodProgress(this.session.url, pos, dur);
    }
  }

  private syncClock(): void {
    var settings = this.deps.storage.getSettings();
    if (!settings.show_player_clock_date) {
      this.clockEl.style.display = 'none';
      return;
    }
    this.clockEl.style.display = 'block';
    var now = new Date();
    var h = now.getHours();
    var m = now.getMinutes();
    var ampm = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    var mm = m < 10 ? '0' + m : String(m);
    var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    this.clockEl.textContent =
      days[now.getDay()] +
      ' ' +
      months[now.getMonth()] +
      ' ' +
      now.getDate() +
      '  •  ' +
      h12 +
      ':' +
      mm +
      ' ' +
      ampm;
  }

  public showOverlay(focusFirstControl?: boolean): void {
    if (!this.session) return;
    this.overlayVisible = true;
    this.overlayEl.style.display = 'block';
    this.applySubtitleStyleCss();
    this.renderOverlay();
    if (focusFirstControl) {
      var target =
        (this.overlayEl.querySelector('[data-hud="menu"]') as HTMLElement) ||
        (this.overlayEl.querySelector('.hud-pill') as HTMLElement);
      focusElement(target);
    }
    this.resetAutoHide();
  }

  public hideOverlay(): void {
    this.overlayVisible = false;
    this.overlayEl.style.display = 'none';
    this.applySubtitleStyleCss();
    this.clearAutoHide();
  }

  private clearAutoHide(): void {
    if (this.autoHideTimer !== null) {
      window.clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
  }

  public resetAutoHide(): void {
    this.clearAutoHide();
    this.autoHideTimer = window.setTimeout(() => {
      if (this.session && this.errorEl.style.display === 'none') {
        this.hideOverlay();
      }
    }, 4500);
  }

  public handleKey(e: KeyboardEvent): boolean {
    if (!this.session) return false;
    var code = e.keyCode || e.which;

    if (this.errorEl.style.display !== 'none') {
      if (isBackKey(e)) {
        e.preventDefault();
        this.errorEl.style.display = 'none';
        this.deps.onExitPlayer();
        return true;
      }
      if (code === TV_KEYS.LEFT) { moveSpatialFocus(this.errorEl, 'left'); e.preventDefault(); return true; }
      if (code === TV_KEYS.RIGHT) { moveSpatialFocus(this.errorEl, 'right'); e.preventDefault(); return true; }
      if (code === TV_KEYS.UP) { moveSpatialFocus(this.errorEl, 'up'); e.preventDefault(); return true; }
      if (code === TV_KEYS.DOWN) { moveSpatialFocus(this.errorEl, 'down'); e.preventDefault(); return true; }
      return false;
    }

    if (isBackKey(e)) {
      e.preventDefault();
      this.deps.onExitPlayer();
      return true;
    }

    if (code === TV_KEYS.PLAY_PAUSE || code === TV_KEYS.PLAY || code === TV_KEYS.PAUSE) {
      e.preventDefault();
      this.deps.avplay.togglePlayPause();
      this.showOverlay(false);
      return true;
    }

    if (code === TV_KEYS.REWIND) {
      e.preventDefault();
      this.deps.avplay.seekRelative(-15000);
      this.showOverlay(false);
      return true;
    }
    if (code === TV_KEYS.FAST_FORWARD) {
      e.preventDefault();
      this.deps.avplay.seekRelative(15000);
      this.showOverlay(false);
      return true;
    }
    if (code === TV_KEYS.INFO) {
      e.preventDefault();
      this.statsVisible = !this.statsVisible;
      this.statsEl.style.display = this.statsVisible ? 'block' : 'none';
      if (this.statsVisible) this.statsEl.textContent = this.deps.avplay.getStatsSummary();
      return true;
    }
    if (code === TV_KEYS.GUIDE || code === TV_KEYS.CH_LIST) {
      e.preventDefault();
      this.deps.onOpenGuide(this.session.backSection || 'GUIDE');
      return true;
    }
    if (code === TV_KEYS.CH_UP) {
      e.preventDefault();
      this.zapChannel(-1);
      return true;
    }
    if (code === TV_KEYS.CH_DOWN) {
      e.preventDefault();
      this.zapChannel(1);
      return true;
    }

    if (!this.overlayVisible) {
      if (
        code === TV_KEYS.ENTER ||
        code === TV_KEYS.UP ||
        code === TV_KEYS.DOWN ||
        code === TV_KEYS.LEFT ||
        code === TV_KEYS.RIGHT
      ) {
        e.preventDefault();
        this.showOverlay(true);
        return true;
      }
      return false;
    }

    this.resetAutoHide();
    if (code === TV_KEYS.LEFT) {
      e.preventDefault();
      moveSpatialFocus(this.overlayEl, 'left');
      return true;
    }
    if (code === TV_KEYS.RIGHT) {
      e.preventDefault();
      moveSpatialFocus(this.overlayEl, 'right');
      return true;
    }
    if (code === TV_KEYS.UP) {
      e.preventDefault();
      moveSpatialFocus(this.overlayEl, 'up');
      return true;
    }
    if (code === TV_KEYS.DOWN) {
      e.preventDefault();
      moveSpatialFocus(this.overlayEl, 'down');
      return true;
    }
    return false;
  }

  private zapChannel(delta: number): void {
    if (!this.session || !this.session.channelList || this.session.channelList.length === 0) {
      showToast('No channel list loaded for Ch+/Ch-');
      return;
    }
    var list = this.session.channelList;
    var cur = typeof this.session.channelIndex === 'number' ? this.session.channelIndex : 0;
    var nextIdx = (cur + delta + list.length) % list.length;
    var target = list[nextIdx];
    this.deps.onPlayChannel({
      title: target.name,
      url: target.url,
      subtitle: target.subtitle,
      streamId: target.streamId,
      isVod: false,
      channelList: list,
      channelIndex: nextIdx,
      backSection: this.session.backSection
    });
  }

  private openDecoderDialog(): void {
    if (!this.session) return;
    this.clearAutoHide();
    var sess = this.session;
    var tsUrl = rewriteLiveOutputFormat(sess.url, 'ts');
    var hlsUrl = rewriteLiveOutputFormat(sess.url, 'm3u8');
    var canRewrite = tsUrl !== hlsUrl;
    var compat =
      typeof sess.compatMode === 'boolean'
        ? sess.compatMode
        : !!this.deps.storage.getSettings().default_compat_decoder;

    var opts: Array<{ label: string; checked?: boolean }> = [
      {
        label: compat
          ? '⚡  Switch to Hardware Fullscreen Mode'
          : '🛡  Switch to Compatibility Letterbox Mode',
        checked: compat
      }
    ];
    if (canRewrite) {
      var isHls = sess.url === hlsUrl;
      opts.push({ label: '📺  Live Format: MPEG-TS (.ts)', checked: !isHls });
      opts.push({ label: '📺  Live Format: HLS (.m3u8)', checked: isHls });
    }
    var defCompat = !!this.deps.storage.getSettings().default_compat_decoder;
    opts.push({
      label: '⚙  Default Mode: ' + (defCompat ? 'Compatibility' : 'Hardware Auto')
    });

    showMenu('⚙', 'Decoder & Stream Format', opts).then((idx) => {
      if (idx === null || !this.session) {
        this.resetAutoHide();
        return;
      }
      if (idx === 0) {
        var nextSession: PlayerSession = Object.assign({}, sess, {
          compatMode: !compat,
          resumePosMs: this.deps.avplay.getPositionMs()
        });
        this.deps.onPlayChannel(nextSession);
        return;
      }
      var offset = canRewrite ? 2 : 0;
      if (canRewrite && idx === 1) {
        this.deps.storage.updateSettings({ live_output_format: 'ts' });
        this.deps.onPlayChannel(Object.assign({}, sess, { url: tsUrl }));
        return;
      }
      if (canRewrite && idx === 2) {
        this.deps.storage.updateSettings({ live_output_format: 'm3u8' });
        this.deps.onPlayChannel(Object.assign({}, sess, { url: hlsUrl }));
        return;
      }
      if (idx === 1 + offset) {
        this.deps.storage.updateSettings({ default_compat_decoder: !defCompat });
        showToast('Default decoder updated');
        this.resetAutoHide();
      }
    });
  }

  private renderOverlay(): void {
    if (!this.session) return;
    var sess = this.session;
    var seekable = this.deps.avplay.isSeekable();
    var pos = this.deps.avplay.getPositionMs();
    var dur = this.deps.avplay.getDurationMs();
    var versions = this.deps.getVersionsForChannel(sess.title, sess.url);
    var recents: RecentChannelItem[] = this.deps.storage.getRecentChannels();
    var sleepLbl = this.deps.getSleepLabel();

    var html =
      '<div class="player-meta-row">' +
      '<div>' +
      '<div class="player-now-title">' +
      escapeHtml(sess.title) +
      '</div>' +
      '<div class="player-now-sub">' +
      escapeHtml(sess.subtitle || (seekable ? 'On Demand' : 'Live Broadcast')) +
      '</div>' +
      '</div>' +
      '<div class="text-muted" style="font-size:18px;">' +
      'Press BACK to return to full listing • OK for controls' +
      '</div>' +
      '</div>';

    if (seekable) {
      var pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;
      html +=
        '<div class="player-time-bar">' +
        '<span class="player-time-cur">' +
        formatDurationMs(pos) +
        '</span>' +
        '<div class="player-progress-track"><div class="player-progress-fill" style="width:' +
        pct.toFixed(1) +
        '%"></div></div>' +
        '<span class="player-time-tot">' +
        formatDurationMs(dur) +
        '</span>' +
        '</div>';
    }

    html += '<div class="player-hud-row">';
    html += '<button type="button" class="hud-pill" data-hud="menu">← Listing</button>';
    html += '<button type="button" class="hud-pill" data-hud="guide">TV Guide</button>';
    html += '<button type="button" class="hud-pill" data-hud="hide">✕ Hide Bar</button>';
    html +=
      '<button type="button" class="hud-pill" data-hud="versions">⇄ Versions (' +
      versions.length +
      ')</button>';
    html += '<button type="button" class="hud-pill" data-hud="playpause">⏯ Play / Pause</button>';
    if (seekable) {
      html += '<button type="button" class="hud-pill" data-hud="rw">⟲ -15s</button>';
      html += '<button type="button" class="hud-pill" data-hud="ff">⟳ +15s</button>';
      html +=
        '<button type="button" class="hud-pill" data-hud="speed">⚡ ' +
        this.deps.avplay.getSpeed() +
        'x</button>';
    }
    if (sess.seriesNextEpisode) {
      html += '<button type="button" class="hud-pill" data-hud="nextep">⏭ Next Ep</button>';
    }
    var hasActiveExt = !!(this.activeExternalSub && this.activeExternalSub.url === sess.url);
    var avSubTracks = this.deps.avplay.getTracks('TEXT');
    var hasActiveEmbedded = !hasActiveExt && avSubTracks.some((t) => t.selected);
    var subBtnLabel = hasActiveExt
      ? 'CC [' + (this.activeExternalSub!.entry.langCode || 'OSv3').toUpperCase() + ']'
      : hasActiveEmbedded
      ? 'CC On'
      : 'CC Subs';
    var subBtnClass = 'hud-pill' + (hasActiveExt || hasActiveEmbedded ? ' active' : '');

    html += '<button type="button" class="hud-pill" data-hud="audio">♫ Audio</button>';
    html += '<button type="button" class="' + subBtnClass + '" data-hud="subs">' + escapeHtml(subBtnLabel) + '</button>';
    html += '<button type="button" class="hud-pill" data-hud="stats">📊 Stats</button>';
    html +=
      '<button type="button" class="hud-pill" data-hud="sleep">⏰ Sleep' +
      (sleepLbl ? ' (' + escapeHtml(sleepLbl) + ')' : '') +
      '</button>';
    html += '<button type="button" class="hud-pill" data-hud="decoder">⚙ Decoder</button>';
    html += '</div>';

    // Row 2: Recents
    html += '<div class="player-hud-row">';
    html += '<span class="text-muted" style="font-size:18px;font-weight:700;margin-right:12px;">RECENT:</span>';
    if (recents.length === 0) {
      html += '<span class="text-muted" style="font-size:18px;">No recent channels yet</span>';
    } else {
      for (var i = 0; i < recents.length; i++) {
        html +=
          '<button type="button" class="hud-pill" data-recent-idx="' +
          i +
          '">' +
          escapeHtml(recents[i].title) +
          '</button>';
      }
      html += '<button type="button" class="hud-pill" data-hud="clearrecents">Clear</button>';
    }
    html += '</div>';

    this.overlayEl.innerHTML = html;

    var bind = (sel: string, fn: () => void) => {
      var el = this.overlayEl.querySelector(sel);
      if (el) el.addEventListener('click', fn);
    };

    bind('[data-hud="menu"]', () => this.deps.onExitPlayer());
    bind('[data-hud="guide"]', () => this.deps.onOpenGuide('GUIDE'));
    bind('[data-hud="hide"]', () => this.hideOverlay());
    bind('[data-hud="versions"]', () => {
      if (versions.length === 0) {
        showToast('No alternate stream versions found');
        return;
      }
      this.clearAutoHide();
      showMenu(
        '⇄',
        'Other Versions',
        versions.map((v) => ({ label: v.name, badge: v.sourceLabel }))
      ).then((idx) => {
        if (idx !== null && versions[idx]) {
          this.deps.onPlayChannel({
            title: versions[idx].name,
            url: versions[idx].url,
            subtitle: versions[idx].sourceLabel,
            backSection: sess.backSection
          });
        } else {
          this.resetAutoHide();
        }
      });
    });
    bind('[data-hud="playpause"]', () => {
      this.deps.avplay.togglePlayPause();
      this.resetAutoHide();
    });
    bind('[data-hud="rw"]', () => {
      this.deps.avplay.seekRelative(-15000);
      this.resetAutoHide();
    });
    bind('[data-hud="ff"]', () => {
      this.deps.avplay.seekRelative(15000);
      this.resetAutoHide();
    });
    bind('[data-hud="speed"]', () => {
      this.clearAutoHide();
      var rates = [0.5, 1, 1.25, 1.5, 2];
      var cur = this.deps.avplay.getSpeed();
      showMenu(
        '⚡',
        'Playback Speed',
        rates.map((r) => ({ label: r + 'x', checked: r === cur }))
      ).then((idx) => {
        if (idx !== null) {
          this.deps.avplay.setSpeed(rates[idx]);
          this.renderOverlay();
        }
        this.resetAutoHide();
      });
    });
    bind('[data-hud="nextep"]', () => {
      this.skipToNextEpisode();
    });
    bind('[data-hud="audio"]', () => {
      this.clearAutoHide();
      var tracks = this.deps.avplay.getTracks('AUDIO');
      if (tracks.length === 0) {
        showMessage('♫', 'Audio Tracks', 'No alternate audio tracks detected on this stream.').then(() =>
          this.resetAutoHide()
        );
        return;
      }
      showMenu(
        '♫',
        'Audio Tracks',
        tracks.map((t) => ({ label: t.label, checked: t.selected }))
      ).then((idx) => {
        if (idx !== null && tracks[idx]) {
          this.deps.avplay.selectTrack('AUDIO', tracks[idx].index);
        }
        this.resetAutoHide();
      });
    });
    bind('[data-hud="subs"]', () => {
      this.openSubtitlesMainMenu();
    });
    bind('[data-hud="stats"]', () => {
      this.statsVisible = !this.statsVisible;
      this.statsEl.style.display = this.statsVisible ? 'block' : 'none';
      if (this.statsVisible) this.statsEl.textContent = this.deps.avplay.getStatsSummary();
      this.resetAutoHide();
    });
    bind('[data-hud="sleep"]', () => {
      this.clearAutoHide();
      this.deps.onOpenSleepTimer().then(() => {
        this.renderOverlay();
        this.resetAutoHide();
      });
    });
    bind('[data-hud="decoder"]', () => this.openDecoderDialog());
    bind('[data-hud="clearrecents"]', () => {
      this.deps.storage.clearRecents();
      this.renderOverlay();
      this.resetAutoHide();
    });

    var recentBtns = this.overlayEl.querySelectorAll('[data-recent-idx]');
    for (var rb = 0; rb < recentBtns.length; rb++) {
      ((btn: HTMLElement) => {
        var rIdx = parseInt(btn.dataset.recentIdx || '0', 10) || 0;
        btn.addEventListener('click', () => {
          var target = recents[rIdx];
          if (target) {
            this.deps.onPlayChannel({ title: target.title, url: target.url, backSection: sess.backSection });
          }
        });
      })(recentBtns[rb] as HTMLElement);
    }
  }

  private findMatchingXtream(streamUrl: string): PlaylistSource | null {
    var list = this.deps.storage.getEnabledPlaylists();
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (s.type === 'xtream' && s.server && streamUrl.indexOf(normalizeServerUrl(s.server)) === 0) {
        return s;
      }
    }
    return this.deps.storage.getPrimaryXtreamSource();
  }

  private openSubtitlesMainMenu(): void {
    if (!this.session) return;
    this.clearAutoHide();
    var sess = this.session;
    var tracks = this.deps.avplay.getTracks('TEXT');
    var hasExt = !!(this.activeExternalSub && this.activeExternalSub.url === sess.url);

    if (tracks.length === 0 && !hasExt) {
      if (sess.isVod) {
        this.openOpenSubtitlesModal();
        return;
      }
      showChoiceDialog<'search' | 'style' | 'cancel'>(
        'CC',
        'Subtitles',
        'This stream has no embedded subtitle tracks.\n\nSearch OpenSubtitles v3 manually by movie or TV show title?',
        [
          { label: 'Cancel', value: 'cancel' },
          { label: 'Aa  Style', value: 'style' },
          { label: '🔍  OpenSubtitles v3', value: 'search', primary: true }
        ]
      ).then((choice) => {
        if (choice === 'search') this.openOpenSubtitlesModal();
        else if (choice === 'style') this.openSubtitleSettingsMenu(() => this.resetAutoHide());
        else this.resetAutoHide();
      });
      return;
    }

    var items: Array<{ label: string; checked?: boolean }> = [{ label: 'Off (Disable Subtitles)' }];
    if (hasExt) {
      items.push({
        label: '🌐  [OSv3] ' + this.activeExternalSub!.entry.langName,
        checked: true
      });
    }
    for (var ti = 0; ti < tracks.length; ti++) {
      items.push({ label: tracks[ti].label, checked: !hasExt && tracks[ti].selected });
    }
    var searchIdx = items.length;
    items.push({ label: '🌐  Search OpenSubtitles v3…' });
    var syncIdx = hasExt ? items.length : -1;
    if (hasExt) {
      items.push({
        label: '⏱  Subtitle Timing Sync (' + formatSyncOffsetLabel(this.activeExternalSub!.offsetMs) + ')…'
      });
    }
    var styleIdx = items.length;
    items.push({ label: 'Aa  Subtitle Size, Style & Language…' });

    showMenu('CC', 'Subtitles (' + tracks.length + ')', items).then((idx) => {
      if (idx === null) {
        this.resetAutoHide();
        return;
      }
      if (idx === 0) {
        this.activeExternalSub = null;
        this.syncSubtitleCueAt(0);
        this.deps.avplay.selectTrack('TEXT', null);
        this.renderOverlay();
        this.resetAutoHide();
        return;
      }
      var embOffset = hasExt ? 2 : 1;
      if (hasExt && idx === 1) {
        this.resetAutoHide();
        return;
      }
      if (idx >= embOffset && idx < embOffset + tracks.length) {
        this.activeExternalSub = null;
        this.syncSubtitleCueAt(0);
        var chosenEmb = tracks[idx - embOffset];
        if (chosenEmb) this.deps.avplay.selectTrack('TEXT', chosenEmb.index);
        this.renderOverlay();
        this.resetAutoHide();
        return;
      }
      if (idx === searchIdx) {
        this.openOpenSubtitlesModal();
      } else if (syncIdx >= 0 && idx === syncIdx) {
        this.openSubtitleSyncMenu();
      } else if (idx === styleIdx) {
        this.openSubtitleSettingsMenu(() => this.resetAutoHide());
      } else {
        this.resetAutoHide();
      }
    });
  }

  private openSubtitleSettingsMenu(onDone?: () => void): void {
    var s = this.deps.storage.getSettings();
    var prefLang = getLanguageLabel(s.sub_pref_lang || 'eng');
    var sp = s.sub_text_sp || 24;
    var styleIdx = Math.max(0, Math.min(2, s.sub_style_mode || 0));
    showMenu('Aa', 'Subtitle Settings', [
      { label: '🌐  Preferred Language: ' + prefLang },
      { label: 'Aa  Text Size: ' + sp + ' sp' },
      { label: '🎨  Style: ' + SUB_STYLE_LABELS[styleIdx] }
    ]).then((idx) => {
      if (idx === 0) {
        var curCode = (s.sub_pref_lang || 'eng').toLowerCase();
        showMenu(
          '🌐',
          'Preferred Subtitle Language',
          SUB_LANG_OPTIONS.map((o) => ({ label: o.label, checked: o.code === curCode }))
        ).then((pick) => {
          if (pick !== null && SUB_LANG_OPTIONS[pick]) {
            this.deps.storage.updateSettings({ sub_pref_lang: SUB_LANG_OPTIONS[pick].code });
            this.lastOpenSubBundle = null;
            this.lastOpenSubBundleUrl = '';
          }
          if (onDone) onDone();
        });
      } else if (idx === 1) {
        showMenu(
          'Aa',
          'Subtitle Text Size',
          SUB_SIZE_VALUES.map((v) => ({ label: v + ' sp' + (v === 24 ? ' (Default)' : ''), checked: v === sp }))
        ).then((pick) => {
          if (pick !== null && SUB_SIZE_VALUES[pick]) {
            this.deps.storage.updateSettings({ sub_text_sp: SUB_SIZE_VALUES[pick] });
            this.applySubtitleStyleCss();
          }
          if (onDone) onDone();
        });
      } else if (idx === 2) {
        showMenu(
          '🎨',
          'Subtitle Appearance Style',
          SUB_STYLE_LABELS.map((lbl, i) => ({ label: lbl, checked: i === styleIdx }))
        ).then((pick) => {
          if (pick === 0 || pick === 1 || pick === 2) {
            this.deps.storage.updateSettings({ sub_style_mode: pick as SubtitleStyleMode });
            this.applySubtitleStyleCss();
          }
          if (onDone) onDone();
        });
      } else if (onDone) {
        onDone();
      }
    });
  }

  private openSubtitleSyncMenu(): void {
    if (!this.session || !this.activeExternalSub || this.activeExternalSub.url !== this.session.url) {
      this.resetAutoHide();
      return;
    }
    var curSub = this.activeExternalSub;
    var offLabel = curSub.offsetMs === 0 ? '0.0s (Default)' : formatSyncOffsetLabel(curSub.offsetMs);
    var deltas = [-2000, -500, 0, 500, 2000];
    showMenu('⏱', 'Subtitle Sync  •  ' + offLabel, [
      { label: '⏪  Earlier  -2.0s' },
      { label: '⏪  Earlier  -0.5s' },
      { label: '↺   Reset Sync  (0.0s)', checked: true },
      { label: '⏩  Later    +0.5s' },
      { label: '⏩  Later    +2.0s' }
    ]).then((idx) => {
      if (idx === null || !this.session || !this.activeExternalSub) {
        this.resetAutoHide();
        return;
      }
      var nextOffset = idx === 2 ? 0 : this.activeExternalSub.offsetMs + deltas[idx];
      this.activeExternalSub.offsetMs = nextOffset;
      this.syncSubtitleCueAt(this.deps.avplay.getPositionMs());
      showToast('Subtitle sync: ' + formatSyncOffsetLabel(nextOffset));
      this.openSubtitleSyncMenu();
    });
  }

  private openOpenSubtitlesModal(): void {
    if (!this.session) return;
    this.clearAutoHide();
    var sess = this.session;
    var curUrl = sess.url;
    var settings = this.deps.storage.getSettings();
    var prefLang = (settings.sub_pref_lang || 'eng').toLowerCase();

    var initialCtx: SubtitleVideoContext;
    if (this.lastOpenSubQueryOverride && this.lastOpenSubQueryOverrideUrl === curUrl) {
      initialCtx = this.lastOpenSubQueryOverride;
    } else {
      var hints = getVodSubtitleHints(curUrl);
      initialCtx = parseSubtitleVideoContext(
        sess.title,
        curUrl,
        hints.yearHint,
        hints.imdbHint,
        !!(hints.isSeries || sess.seriesNextEpisode)
      );
    }

    var xtSource = this.findMatchingXtream(curUrl);
    var closed = false;
    var prefOnlyFilter = prefLang !== 'all';
    var curBundle: OpenSubSearchBundle | null = null;
    var visibleEntries: OpenSubEntry[] = [];

    openCustomModal<void>(
      '🌐',
      'OpenSubtitles v3 (Zero-Login)',
      (body, close) => {
        var summaryEl = document.createElement('div');
        summaryEl.className = 'os-summary';
        summaryEl.textContent = 'Searching OpenSubtitles v3 for ' + initialCtx.cleanTitle + '…';
        body.appendChild(summaryEl);

        var toolbar = document.createElement('div');
        toolbar.className = 'os-toolbar';
        body.appendChild(toolbar);

        var editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'tv-btn';
        editBtn.textContent = '🔍 Edit Search';
        toolbar.appendChild(editBtn);

        var switchBtn = document.createElement('button');
        switchBtn.type = 'button';
        switchBtn.className = 'tv-btn';
        switchBtn.style.display = 'none';
        switchBtn.textContent = '⇄ Match';
        toolbar.appendChild(switchBtn);

        var filterBtn = document.createElement('button');
        filterBtn.type = 'button';
        filterBtn.className = 'tv-btn';
        filterBtn.style.display = 'none';
        toolbar.appendChild(filterBtn);

        var styleBtn = document.createElement('button');
        styleBtn.type = 'button';
        styleBtn.className = 'tv-btn';
        styleBtn.textContent = 'Aa Style';
        toolbar.appendChild(styleBtn);

        var statusEl = document.createElement('div');
        statusEl.className = 'os-status';
        statusEl.textContent = 'Matching IMDb & querying OpenSubtitles v3…';
        body.appendChild(statusEl);

        var listEl = document.createElement('div');
        listEl.className = 'os-list';
        listEl.style.display = 'none';
        body.appendChild(listEl);

        var renderResults = () => {
          if (closed || !curBundle) return;
          if (curBundle.activeMatch) {
            var epNote =
              curBundle.queryContext.isSeries && curBundle.queryContext.episode > 0
                ? '  •  S' +
                  (curBundle.queryContext.season < 10 ? '0' : '') +
                  curBundle.queryContext.season +
                  'E' +
                  (curBundle.queryContext.episode < 10 ? '0' : '') +
                  curBundle.queryContext.episode
                : '';
            var yrStr = curBundle.activeMatch.year > 0 ? ' (' + curBundle.activeMatch.year + ')' : '';
            summaryEl.className = 'os-summary matched';
            summaryEl.textContent =
              'Match: ' +
              curBundle.activeMatch.name +
              yrStr +
              epNote +
              (curBundle.sourceUsed ? '  •  ' + curBundle.sourceUsed : '');
          } else {
            summaryEl.className = 'os-summary';
            summaryEl.textContent = 'Title: ' + curBundle.queryContext.cleanTitle;
          }

          if (curBundle.titleMatches.length > 1) {
            switchBtn.style.display = 'inline-block';
            switchBtn.textContent = '⇄ Match (' + curBundle.titleMatches.length + ')';
          } else {
            switchBtn.style.display = 'none';
          }

          var curPref = (this.deps.storage.getSettings().sub_pref_lang || 'eng').toLowerCase();
          var matched: OpenSubEntry[] = [];
          var others: OpenSubEntry[] = [];
          for (var si = 0; si < curBundle.subtitles.length; si++) {
            var item = curBundle.subtitles[si];
            if (curPref !== 'all' && matchesPreferredLanguage(item.langCode, curPref)) matched.push(item);
            else others.push(item);
          }
          if (prefOnlyFilter && matched.length === 0 && curBundle.subtitles.length > 0) {
            prefOnlyFilter = false;
          }
          visibleEntries = curPref === 'all' ? curBundle.subtitles.slice() : prefOnlyFilter ? matched : matched.concat(others);

          if (curPref !== 'all' && curBundle.subtitles.length > 0) {
            filterBtn.style.display = 'inline-block';
            filterBtn.textContent = prefOnlyFilter
              ? '🌐 ' + getLanguageLabel(curPref) + ' (' + matched.length + ')'
              : '🌐 All (' + curBundle.subtitles.length + ')';
          } else {
            filterBtn.style.display = 'none';
          }

          listEl.innerHTML = '';
          if (visibleEntries.length === 0) {
            listEl.style.display = 'none';
            statusEl.style.display = 'block';
            statusEl.textContent =
              curBundle.errorMessage || 'No OpenSubtitles v3 entries found for this title.';
            focusElement(editBtn);
            return;
          }

          statusEl.style.display = 'none';
          listEl.style.display = 'block';
          var firstOpt: HTMLElement | null = null;
          for (var vi = 0; vi < visibleEntries.length; vi++) {
            ((sub: OpenSubEntry, idx: number) => {
              var isCur =
                this.activeExternalSub &&
                this.activeExternalSub.url === curUrl &&
                this.activeExternalSub.entry.url === sub.url;
              var opt = document.createElement('button');
              opt.type = 'button';
              opt.className = 'menu-option' + (isCur ? ' checked' : '');
              opt.innerHTML =
                '<span>' +
                escapeHtml(
                  (isCur ? '✓  ' : '') +
                    sub.langName +
                    '  •  ' +
                    (sub.detailLabel || 'Track #' + (idx + 1))
                ) +
                '</span>';
              opt.addEventListener('click', () => {
                listEl.style.display = 'none';
                statusEl.style.display = 'block';
                statusEl.textContent = 'Downloading ' + sub.langName + ' subtitle…';
                fetchAndParseSubtitleCues(sub)
                  .then((cues) => {
                    if (closed || !this.session || this.session.url !== curUrl) return;
                    this.deps.avplay.selectTrack('TEXT', null);
                    this.activeExternalSub = { entry: sub, cues: cues, offsetMs: 0, url: curUrl };
                    this.applySubtitleStyleCss();
                    this.renderOverlay();
                    showToast('Subtitle loaded: ' + sub.langName + ' (' + cues.length + ' lines)');
                    closed = true;
                    close(null);
                  })
                  .catch((err) => {
                    if (closed) return;
                    statusEl.style.display = 'none';
                    listEl.style.display = 'block';
                    showToast('Subtitle load failed: ' + (err instanceof Error ? err.message : String(err)));
                  });
              });
              if (!firstOpt) firstOpt = opt;
              listEl.appendChild(opt);
            })(visibleEntries[vi], vi);
          }
          focusElement(firstOpt);
        };

        var runQuery = (qCtx: SubtitleVideoContext, explicitImdb?: string) => {
          statusEl.style.display = 'block';
          listEl.style.display = 'none';
          summaryEl.className = 'os-summary';
          summaryEl.textContent = 'Searching OpenSubtitles v3 for ' + qCtx.cleanTitle + '…';
          statusEl.textContent = 'Matching IMDb & fetching available tracks…';
          var curPref = (this.deps.storage.getSettings().sub_pref_lang || 'eng').toLowerCase();
          searchOpenSubtitles(qCtx, curPref, xtSource, explicitImdb).then((bundle) => {
            if (closed || !this.session || this.session.url !== curUrl) return;
            curBundle = bundle;
            if (!bundle.errorMessage && bundle.subtitles.length > 0) {
              this.lastOpenSubBundle = bundle;
              this.lastOpenSubBundleUrl = curUrl;
            }
            renderResults();
          });
        };

        filterBtn.addEventListener('click', () => {
          if (!curBundle || curBundle.subtitles.length === 0) return;
          prefOnlyFilter = !prefOnlyFilter;
          renderResults();
        });

        styleBtn.addEventListener('click', () => {
          this.openSubtitleSettingsMenu(() => {
            if (!closed && curBundle) {
              prefOnlyFilter = (this.deps.storage.getSettings().sub_pref_lang || 'eng') !== 'all';
              renderResults();
            }
          });
        });

        editBtn.addEventListener('click', () => {
          var base = curBundle ? curBundle.queryContext : initialCtx;
          closed = true;
          close(null);
          this.openEditOpenSubtitlesModal(base);
        });

        switchBtn.addEventListener('click', () => {
          if (!curBundle || curBundle.titleMatches.length < 2) return;
          var matches = curBundle.titleMatches;
          showMenu(
            '🎞',
            'Select Matching Title',
            matches.map((tm) => ({
              label:
                tm.name +
                (tm.year > 0 ? ' (' + tm.year + ')' : '') +
                (tm.type === 'series' ? ' [TV Series]' : ''),
              badge: tm.imdbId,
              checked: !!(curBundle!.activeMatch && tm.imdbId === curBundle!.activeMatch.imdbId)
            }))
          ).then((mIdx) => {
            if (closed || mIdx === null || !matches[mIdx]) return;
            var picked = matches[mIdx];
            var base = curBundle ? curBundle.queryContext : initialCtx;
            var overridden: SubtitleVideoContext = {
              rawTitle: base.rawTitle,
              streamUrl: base.streamUrl,
              cleanTitle: picked.name,
              year: picked.year,
              isSeries: picked.type === 'series',
              season: picked.type === 'series' ? Math.max(1, base.season) : 0,
              episode: picked.type === 'series' ? Math.max(1, base.episode) : 0,
              imdbId: picked.imdbId,
              xtreamVodId: base.xtreamVodId
            };
            this.lastOpenSubQueryOverride = overridden;
            this.lastOpenSubQueryOverrideUrl = curUrl;
            this.lastOpenSubBundle = null;
            this.lastOpenSubBundleUrl = '';
            runQuery(overridden, picked.imdbId);
          });
        });

        if (
          this.lastOpenSubBundle &&
          this.lastOpenSubBundleUrl === curUrl &&
          !this.lastOpenSubBundle.errorMessage
        ) {
          curBundle = this.lastOpenSubBundle;
          renderResults();
        } else {
          runQuery(initialCtx, initialCtx.imdbId);
        }
      },
      [{ label: 'Close', value: null }]
    ).then(() => {
      closed = true;
      this.resetAutoHide();
    });
  }

  private openEditOpenSubtitlesModal(baseCtx: SubtitleVideoContext): void {
    if (!this.session) return;
    var curUrl = this.session.url;
    var titleInp!: HTMLInputElement;
    var yearInp!: HTMLInputElement;
    var seasonInp!: HTMLInputElement;
    var epInp!: HTMLInputElement;

    openCustomModal<boolean>(
      '🔍',
      'Edit OpenSubtitles Search',
      (body) => {
        var lbl = document.createElement('div');
        lbl.className = 'form-label';
        lbl.textContent = 'Movie or TV Show Title';
        body.appendChild(lbl);

        titleInp = document.createElement('input');
        titleInp.type = 'text';
        titleInp.className = 'tv-input';
        titleInp.value = baseCtx.cleanTitle || this.session!.title;
        titleInp.placeholder = 'e.g. Inception';
        body.appendChild(titleInp);

        var row = document.createElement('div');
        row.className = 'os-form-row';
        body.appendChild(row);

        var addNumCol = (caption: string, initVal: string, ph: string): HTMLInputElement => {
          var col = document.createElement('div');
          col.className = 'os-form-col';
          var cLbl = document.createElement('div');
          cLbl.className = 'form-label';
          cLbl.textContent = caption;
          col.appendChild(cLbl);
          var inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'tv-input';
          inp.value = initVal;
          inp.placeholder = ph;
          col.appendChild(inp);
          row.appendChild(col);
          return inp;
        };

        yearInp = addNumCol('Year (opt)', baseCtx.year > 0 ? String(baseCtx.year) : '', '2010');
        seasonInp = addNumCol(
          'Season (TV)',
          baseCtx.isSeries ? String(Math.max(1, baseCtx.season)) : '',
          '1'
        );
        epInp = addNumCol(
          'Episode (TV)',
          baseCtx.isSeries && baseCtx.episode > 0 ? String(baseCtx.episode) : '',
          '1'
        );
      },
      [
        { label: 'Cancel', value: false },
        { label: '🔍  Search OpenSubtitles', primary: true, value: true }
      ]
    ).then((submitted) => {
      if (!submitted) {
        this.resetAutoHide();
        return;
      }
      var nextTitle = (titleInp.value || '').trim();
      if (!nextTitle) {
        showToast('Enter a title to search');
        this.resetAutoHide();
        return;
      }
      var nextYear = parseInt((yearInp.value || '').trim(), 10) || 0;
      var sVal = (seasonInp.value || '').trim();
      var eVal = (epInp.value || '').trim();
      var nextEp = eVal ? Math.max(1, parseInt(eVal, 10) || 1) : 0;
      var nextSeason = nextEp > 0 ? Math.max(0, parseInt(sVal || '1', 10) || 1) : 0;
      var isTv = nextEp > 0;
      this.lastOpenSubQueryOverride = {
        rawTitle: baseCtx.rawTitle,
        streamUrl: baseCtx.streamUrl,
        cleanTitle: nextTitle,
        year: nextYear,
        isSeries: isTv,
        season: nextSeason,
        episode: nextEp,
        imdbId: '',
        xtreamVodId: baseCtx.xtreamVodId
      };
      this.lastOpenSubQueryOverrideUrl = curUrl;
      this.lastOpenSubBundle = null;
      this.lastOpenSubBundleUrl = '';
      this.openOpenSubtitlesModal();
    });
  }
}
