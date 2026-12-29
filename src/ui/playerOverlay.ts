import { invalidateSeriesDetailCache } from '../api/xtream';
import { AvPlayController } from '../player/avplayController';
import { escapeHtml, formatDurationMs, rewriteLiveOutputFormat } from '../store/helpers';
import { AppStorage } from '../store/storage';
import { PlayerBackTarget, PlayerSession, RecentChannelItem, StreamVersionOption } from '../types';
import { showMenu, showMessage, showToast } from './dialogs';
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
    html += '<button type="button" class="hud-pill" data-hud="audio">♫ Audio</button>';
    html += '<button type="button" class="hud-pill" data-hud="subs">CC Subs</button>';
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
      this.clearAutoHide();
      var tracks = this.deps.avplay.getTracks('TEXT');
      if (tracks.length === 0) {
        showMessage('CC', 'Subtitles', 'This stream has no embedded subtitle tracks.').then(() =>
          this.resetAutoHide()
        );
        return;
      }
      var items: Array<{ label: string; checked?: boolean }> = [{ label: 'Off (Disable Subtitles)' }];
      for (var ti = 0; ti < tracks.length; ti++) {
        items.push({ label: tracks[ti].label, checked: tracks[ti].selected });
      }
      showMenu('CC', 'Subtitles', items).then((idx) => {
        if (idx === 0) this.deps.avplay.selectTrack('TEXT', null);
        else if (idx !== null && tracks[idx - 1]) this.deps.avplay.selectTrack('TEXT', tracks[idx - 1].index);
        this.resetAutoHide();
      });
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
}
