import { formatDurationMs } from '../store/helpers';

export interface PlayerTrackItem {
  type: 'AUDIO' | 'TEXT';
  index: number;
  label: string;
  selected: boolean;
}

export interface AvPlayEvents {
  onStateChange: (state: string) => void;
  onBuffering: (active: boolean, percent?: number) => void;
  onTimeUpdate: (posMs: number, durMs: number) => void;
  onCompleted: () => void;
  onError: (message: string) => void;
  onReconnect: (attempt: number, maxAttempts: number) => void;
}

export class AvPlayController {
  private events: AvPlayEvents;
  private isPlaying = false;
  private currentUrl = '';
  private currentPosMs = 0;
  private currentDurMs = 0;
  private currentSpeed = 1.0;
  private compatMode = false;
  private subtitleDisabled = false;
  private selectedAudioIndex = -1;
  private selectedTextIndex = -1;
  private stallTimer: number | null = null;
  private lastProgressMs = 0;
  private lastProgressAt = 0;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 5;
  private reconnectTimer: number | null = null;
  private completionTimer: number | null = null;
  private openCooldownTimer: number | null = null;
  private postPlaySeekTimer: number | null = null;
  private openSeq = 0;
  private attemptSeq = 0;
  private pendingSeekMs = 0;
  private hadNativeSession = false;
  private lastNativeClosedAt = 0;
  private lastSessionErrored = false;
  private bufferingShown = false;
  private healthyTicksSinceAttempt = 0;
  private wasSuspended = false;
  private wasPlayingBeforeSuspend = false;
  private completedHandled = false;
  private fallbackVideo: HTMLVideoElement | null = null;
  private lastSubtitleText = '';

  constructor(events: AvPlayEvents) {
    this.events = events;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (!this.hasNativeAvPlay() || !this.currentUrl || this.completedHandled) return;
        var av = window.webapis!.avplay!;
        if (document.hidden) {
          this.wasPlayingBeforeSuspend = this.isPlaying;
          this.wasSuspended = true;
          this.stopStallWatchdog();
          try {
            if (typeof av.suspend === 'function') av.suspend();
            else if (this.isPlaying) av.pause();
          } catch (_suspErr) {
            // ignore suspend errors
          }
        } else if (this.wasSuspended) {
          var resumePlay = this.wasPlayingBeforeSuspend;
          this.wasSuspended = false;
          this.wasPlayingBeforeSuspend = false;
          try {
            if (typeof av.restore === 'function') {
              av.restore(this.currentUrl, this.currentPosMs, false);
            }
            if (resumePlay) {
              if (!this.isPlaying) av.play();
              this.isPlaying = true;
              this.lastProgressAt = Date.now();
              this.startStallWatchdog();
            } else {
              av.pause();
              this.isPlaying = false;
            }
          } catch (_restErr) {
            if (resumePlay) {
              this.startNativeAvPlay(this.currentUrl, this.currentPosMs, this.compatMode);
            }
          }
        }
      });
    }
  }

  public hasNativeAvPlay(): boolean {
    return !!(window.webapis && window.webapis.avplay);
  }

  public hasCompletedPlayback(): boolean {
    return this.completedHandled;
  }

  private formatErrorDetail(err: unknown): string {
    if (!err) return 'Unknown playback error';
    if (typeof err === 'string') return err;
    if (err instanceof Error) return err.message || err.name || 'Playback error';
    if (typeof err === 'object') {
      var rec = err as Record<string, unknown>;
      if (rec.message) return String(rec.message);
      if (rec.name) return String(rec.name);
      try {
        return JSON.stringify(rec);
      } catch (_e) {
        return 'Playback error';
      }
    }
    return String(err);
  }

  private stopAndCloseNative(): void {
    if (!this.hasNativeAvPlay()) return;
    var av = window.webapis!.avplay!;
    var noop = () => {};
    try {
      av.setListener({
        onbufferingstart: noop,
        onbufferingprogress: noop,
        onbufferingcomplete: noop,
        oncurrentplaytime: noop,
        onstreamcompleted: noop,
        onsubtitlechange: noop,
        onerror: noop
      });
    } catch (_listenerErr) {
      // ignore listener clear failure
    }
    var st = '';
    try {
      st = av.getState() || '';
    } catch (_getErr) {
      st = '';
    }
    if (st === 'NONE') {
      return;
    }
    try {
      if (st && st !== 'IDLE') av.stop();
    } catch (_stopErr) {
      // ignore stop state transition error
    }
    try {
      av.close();
    } catch (_closeErr) {
      // ignore already closed
    }
    this.lastNativeClosedAt = Date.now();
  }

  private isNearEndOfStream(): boolean {
    if (this.currentDurMs < 15000 || this.currentPosMs <= 0) return false;
    var remaining = this.currentDurMs - this.currentPosMs;
    return remaining <= 10000 || this.currentPosMs >= this.currentDurMs * 0.97;
  }

  private schedulePlaybackCompleted(): void {
    if (this.completedHandled) return;
    this.completedHandled = true;
    this.isPlaying = false;
    this.stopStallWatchdog();
    this.events.onBuffering(false, 100);
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.postPlaySeekTimer !== null) {
      window.clearTimeout(this.postPlaySeekTimer);
      this.postPlaySeekTimer = null;
    }
    var snapPos = this.currentPosMs;
    var snapDur = this.currentDurMs;
    var finishedUrl = this.currentUrl;
    if (this.completionTimer !== null) {
      window.clearTimeout(this.completionTimer);
    }
    // Defer closing & emitting onCompleted cleanly out of native AVPlay listener stack
    this.completionTimer = window.setTimeout(() => {
      this.completionTimer = null;
      if (this.currentUrl && finishedUrl && this.currentUrl !== finishedUrl) return;
      this.close();
      this.currentPosMs = snapPos;
      this.currentDurMs = snapDur;
      this.events.onStateChange('COMPLETED');
      this.events.onCompleted();
    }, 100);
  }

  public open(url: string, resumePosMs: number, compatMode: boolean): void {
    this.close();
    var cleanUrl = (url || '').trim();
    this.currentUrl = cleanUrl;
    this.currentPosMs = resumePosMs > 0 ? resumePosMs : 0;
    this.currentDurMs = 0;
    this.currentSpeed = 1.0;
    this.compatMode = compatMode;
    this.selectedAudioIndex = -1;
    this.selectedTextIndex = -1;
    this.subtitleDisabled = false;
    this.reconnectAttempts = 0;
    this.completedHandled = false;
    this.wasSuspended = false;
    this.wasPlayingBeforeSuspend = false;
    this.lastSubtitleText = '';
    this.lastProgressMs = 0;
    this.lastProgressAt = Date.now();
    document.body.classList.add('player-active');

    if (!/^https?:\/\//i.test(cleanUrl)) {
      this.events.onError('Could not play stream — invalid or missing stream URL.');
      return;
    }

    if (this.hasNativeAvPlay()) {
      var minCooldown = this.lastSessionErrored ? 480 : 300;
      var elapsed = this.lastNativeClosedAt > 0 ? Date.now() - this.lastNativeClosedAt : 9999;
      if (this.hadNativeSession && elapsed < minCooldown) {
        var seq = this.openSeq;
        var waitMs = minCooldown - elapsed;
        this.bufferingShown = true;
        this.events.onBuffering(true, 0);
        this.openCooldownTimer = window.setTimeout(() => {
          this.openCooldownTimer = null;
          if (seq !== this.openSeq || !this.currentUrl) return;
          this.startNativeAvPlay(cleanUrl, this.currentPosMs, compatMode);
        }, waitMs);
      } else {
        this.startNativeAvPlay(cleanUrl, this.currentPosMs, compatMode);
      }
    } else {
      this.startFallbackVideo(cleanUrl, this.currentPosMs);
    }
  }

  private startNativeAvPlay(url: string, resumePosMs: number, compat: boolean): void {
    var av = window.webapis!.avplay!;
    var seq = ++this.attemptSeq;
    var sessionAtStart = this.openSeq;
    var isStale = () => seq !== this.attemptSeq || sessionAtStart !== this.openSeq || !this.currentUrl;

    try {
      this.stopAndCloseNative();
      this.hadNativeSession = true;
      this.lastSessionErrored = false;
      this.pendingSeekMs = resumePosMs > 0 ? resumePosMs : 0;
      this.healthyTicksSinceAttempt = 0;
      this.bufferingShown = true;
      if (this.postPlaySeekTimer !== null) {
        window.clearTimeout(this.postPlaySeekTimer);
        this.postPlaySeekTimer = null;
      }

      var flushPendingSeek = () => {
        if (isStale() || !this.isPlaying || this.pendingSeekMs <= 0) return;
        var targetMs = this.pendingSeekMs;
        this.pendingSeekMs = 0;
        if (this.postPlaySeekTimer !== null) {
          window.clearTimeout(this.postPlaySeekTimer);
          this.postPlaySeekTimer = null;
        }
        try {
          av.seekTo(
            targetMs,
            () => {
              if (!isStale()) this.lastProgressAt = Date.now();
            },
            () => {
              // ignore non-seekable streams gracefully
            }
          );
        } catch (_seekErr) {
          // ignore non-seekable streams
        }
      };

      av.open(url);
      av.setDisplayRect(0, 0, 1920, 1080);
      try {
        av.setDisplayMethod(
          compat ? 'PLAYER_DISPLAY_MODE_LETTER_BOX' : 'PLAYER_DISPLAY_MODE_FULL_SCREEN'
        );
      } catch (_ignored) {
        // optional
      }

      try {
        av.setStreamingProperty('USER_AGENT', 'VLC/3.0.18 LibVLC/3.0.18');
      } catch (_ignored) {
        // optional
      }

      try {
        av.setTimeoutForBuffering(compat ? 30 : 20);
      } catch (_ignored) {
        // optional
      }

      if (!compat && /\.(m3u8|mpd)(\?|$)|manifest/i.test(url)) {
        try {
          av.setStreamingProperty('ADAPTIVE_INFO', 'FIXED_MAX_RESOLUTION=3840X2160');
        } catch (_ignored) {
          // ignored on non-adaptive streams
        }
      }

      av.setListener({
        onbufferingstart: () => {
          if (isStale() || this.completedHandled) return;
          this.bufferingShown = true;
          this.events.onBuffering(true, 0);
        },
        onbufferingprogress: (pct: number) => {
          if (isStale() || this.completedHandled) return;
          this.bufferingShown = true;
          this.events.onBuffering(true, pct);
        },
        onbufferingcomplete: () => {
          if (isStale() || this.completedHandled) return;
          this.bufferingShown = false;
          this.reconnectAttempts = 0;
          this.lastProgressAt = Date.now();
          this.events.onBuffering(false, 100);
        },
        oncurrentplaytime: (ms: number) => {
          if (isStale() || this.completedHandled) return;
          if (this.pendingSeekMs > 0) {
            flushPendingSeek();
            return;
          }
          this.currentPosMs = ms;
          if (ms !== this.lastProgressMs) {
            this.lastProgressMs = ms;
            this.lastProgressAt = Date.now();
            this.healthyTicksSinceAttempt++;
            if (this.healthyTicksSinceAttempt >= 2) {
              if (this.bufferingShown) {
                this.bufferingShown = false;
                this.events.onBuffering(false, 100);
              }
              if (this.reconnectAttempts > 0) {
                this.reconnectAttempts = 0;
              }
            }
          }
          try {
            var d = av.getDuration();
            if (typeof d === 'number' && !isNaN(d) && d > 0) {
              this.currentDurMs = d;
            }
          } catch (_ignored) {
            // live stream duration may be 0
          }
          this.events.onTimeUpdate(this.currentPosMs, this.currentDurMs);
        },
        onstreamcompleted: () => {
          if (isStale()) return;
          this.schedulePlaybackCompleted();
        },
        onsubtitlechange: (_dur: number, text: string) => {
          if (isStale()) return;
          this.lastSubtitleText = (text || '').replace(/<[^>]+>/g, '').trim();
        },
        onerror: (errType: string) => {
          if (isStale()) return;
          this.handlePlaybackFailure('AVPlay error: ' + this.formatErrorDetail(errType));
        }
      });

      this.events.onBuffering(true, 0);
      av.prepareAsync(
        () => {
          if (isStale()) {
            this.stopAndCloseNative();
            return;
          }
          try {
            av.play();
            this.isPlaying = true;
            this.lastProgressAt = Date.now();
            this.events.onStateChange('PLAYING');
            this.startStallWatchdog();
            if (this.pendingSeekMs > 0) {
              this.postPlaySeekTimer = window.setTimeout(flushPendingSeek, 350);
            }
          } catch (playErr) {
            this.handlePlaybackFailure(this.formatErrorDetail(playErr));
          }
        },
        (prepErr: unknown) => {
          if (isStale()) return;
          this.handlePlaybackFailure(this.formatErrorDetail(prepErr) || 'Unable to prepare stream');
        }
      );
    } catch (err) {
      if (!isStale()) {
        this.handlePlaybackFailure(this.formatErrorDetail(err));
      }
    }
  }

  private startFallbackVideo(url: string, resumePosMs: number): void {
    var vid = document.createElement('video');
    vid.id = 'fallback-video';
    vid.className = 'fallback-video';
    vid.autoplay = true;
    vid.playsInline = true;
    vid.controls = false;
    vid.src = url;

    vid.addEventListener('loadedmetadata', () => {
      if (isFinite(vid.duration) && vid.duration > 0) {
        this.currentDurMs = Math.floor(vid.duration * 1000);
        if (resumePosMs > 0 && resumePosMs < this.currentDurMs) {
          vid.currentTime = resumePosMs / 1000;
        }
      }
    });
    vid.addEventListener('playing', () => {
      this.isPlaying = true;
      this.events.onBuffering(false, 100);
      this.events.onStateChange('PLAYING');
    });
    vid.addEventListener('pause', () => {
      this.isPlaying = false;
      this.events.onStateChange('PAUSED');
    });
    vid.addEventListener('waiting', () => {
      this.events.onBuffering(true, 0);
    });
    vid.addEventListener('timeupdate', () => {
      this.currentPosMs = Math.floor((vid.currentTime || 0) * 1000);
      this.currentDurMs = isFinite(vid.duration) && vid.duration > 0 ? Math.floor(vid.duration * 1000) : 0;
      this.events.onTimeUpdate(this.currentPosMs, this.currentDurMs);
    });
    vid.addEventListener('ended', () => {
      this.schedulePlaybackCompleted();
    });
    vid.addEventListener('error', () => {
      this.events.onBuffering(false, 0);
      this.events.onError('Stream format not supported in browser preview (works via AVPlay on Samsung TV).');
    });

    this.fallbackVideo = vid;
    document.body.insertBefore(vid, document.body.firstChild);
    this.events.onBuffering(true, 0);
    try {
      var p = vid.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // autoplay restriction in non-TV browser preview
        });
      }
    } catch (_ignored) {
      // ignore
    }
  }

  private handlePlaybackFailure(msg: string): void {
    if (this.completedHandled) return;
    if (this.isNearEndOfStream()) {
      this.schedulePlaybackCompleted();
      return;
    }
    this.isPlaying = false;
    this.lastSessionErrored = true;
    this.events.onBuffering(false, 0);
    this.stopStallWatchdog();
    if (this.postPlaySeekTimer !== null) {
      window.clearTimeout(this.postPlaySeekTimer);
      this.postPlaySeekTimer = null;
    }
    this.stopAndCloseNative();

    var attemptLimit = this.lastProgressMs > 0 ? this.maxReconnectAttempts : 3;
    if (this.reconnectAttempts < attemptLimit && this.currentUrl) {
      this.reconnectAttempts++;
      var attempt = this.reconnectAttempts;
      var seq = this.openSeq;
      this.events.onReconnect(attempt, attemptLimit);
      var delay = Math.min(8000, attempt * 1500);
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null;
        if (seq !== this.openSeq || !this.currentUrl) return;
        if (this.hasNativeAvPlay()) {
          this.startNativeAvPlay(this.currentUrl, this.currentPosMs, this.compatMode);
        }
      }, delay);
      return;
    }
    this.events.onError(msg);
  }

  private startStallWatchdog(): void {
    this.stopStallWatchdog();
    this.stallTimer = window.setInterval(() => {
      if (!this.isPlaying || !this.hasNativeAvPlay() || this.completedHandled) return;
      var now = Date.now();
      var stalledMs = now - this.lastProgressAt;
      if (this.currentDurMs >= 15000 && this.currentPosMs > 0) {
        var remaining = this.currentDurMs - this.currentPosMs;
        var veryNearEnd = remaining <= 5000 || this.currentPosMs >= this.currentDurMs * 0.985;
        if (veryNearEnd && stalledMs >= 2200) {
          this.schedulePlaybackCompleted();
          return;
        }
      }
      try {
        var st = window.webapis!.avplay!.getState();
        if ((st === 'NONE' || st === 'IDLE') && stalledMs >= 4000) {
          this.lastProgressAt = now;
          this.handlePlaybackFailure('Native player stopped unexpectedly');
          return;
        }
      } catch (_stateErr) {
        // ignore state read failure
      }
      if (stalledMs > 36000) {
        this.lastProgressAt = now;
        this.handlePlaybackFailure('Stream timed out (no progress for 36s)');
      }
    }, 1000);
  }

  private stopStallWatchdog(): void {
    if (this.stallTimer !== null) {
      window.clearInterval(this.stallTimer);
      this.stallTimer = null;
    }
  }

  public togglePlayPause(): boolean {
    if (this.hasNativeAvPlay()) {
      var av = window.webapis!.avplay!;
      try {
        if (this.isPlaying) {
          av.pause();
          this.isPlaying = false;
          this.events.onStateChange('PAUSED');
        } else {
          av.play();
          this.isPlaying = true;
          this.lastProgressAt = Date.now();
          this.events.onStateChange('PLAYING');
        }
      } catch (_e) {
        // ignore
      }
      return this.isPlaying;
    }
    if (this.fallbackVideo) {
      if (this.fallbackVideo.paused) {
        this.fallbackVideo.play();
        this.isPlaying = true;
      } else {
        this.fallbackVideo.pause();
        this.isPlaying = false;
      }
    }
    return this.isPlaying;
  }

  public isSeekable(): boolean {
    return this.currentDurMs > 10000;
  }

  public seekRelative(deltaMs: number): void {
    if (!this.isSeekable()) return;
    if (this.hasNativeAvPlay()) {
      var av = window.webapis!.avplay!;
      try {
        if (deltaMs > 0) av.jumpForward(deltaMs);
        else av.jumpBackward(Math.abs(deltaMs));
        this.lastProgressAt = Date.now();
      } catch (_e) {
        // ignore
      }
      return;
    }
    if (this.fallbackVideo) {
      var nextSec = Math.max(0, Math.min(this.fallbackVideo.duration || 0, this.fallbackVideo.currentTime + deltaMs / 1000));
      this.fallbackVideo.currentTime = nextSec;
    }
  }

  public setSpeed(speed: number): void {
    this.currentSpeed = speed;
    if (this.hasNativeAvPlay()) {
      try {
        window.webapis!.avplay!.setSpeed(speed);
      } catch (_e) {
        // ignore
      }
    } else if (this.fallbackVideo) {
      this.fallbackVideo.playbackRate = speed;
    }
  }

  public getSpeed(): number {
    return this.currentSpeed;
  }

  public getTracks(kind: 'AUDIO' | 'TEXT'): PlayerTrackItem[] {
    var out: PlayerTrackItem[] = [];
    if (!this.hasNativeAvPlay()) return out;
    try {
      var infos = window.webapis!.avplay!.getTotalTrackInfo() || [];
      for (var i = 0; i < infos.length; i++) {
        var tr = infos[i];
        if (tr.type !== kind) continue;
        var extra: Record<string, unknown> = {};
        try {
          extra = JSON.parse(tr.extra_info || '{}') as Record<string, unknown>;
        } catch (_e) {
          extra = {};
        }
        var lang = String(extra.language || extra.track_lang || '').toUpperCase();
        var ch = extra.channels ? String(extra.channels) + 'ch' : '';
        var codec = extra.fourCC ? String(extra.fourCC) : '';
        var parts: string[] = [
          lang && lang !== 'UND' ? lang : (kind === 'AUDIO' ? 'Audio' : 'Subtitle') + ' #' + tr.index
        ];
        if (ch) parts.push(ch);
        if (codec) parts.push(codec);

        var isSel =
          kind === 'AUDIO'
            ? this.selectedAudioIndex === tr.index || (this.selectedAudioIndex === -1 && out.length === 0)
            : !this.subtitleDisabled && this.selectedTextIndex === tr.index;

        out.push({
          type: kind,
          index: tr.index,
          label: parts.join(' • '),
          selected: isSel
        });
      }
    } catch (_e) {
      // ignore if stream not ready
    }
    return out;
  }

  public selectTrack(kind: 'AUDIO' | 'TEXT', index: number | null): void {
    if (!this.hasNativeAvPlay()) return;
    var av = window.webapis!.avplay!;
    try {
      if (kind === 'TEXT' && index === null) {
        this.subtitleDisabled = true;
        this.selectedTextIndex = -1;
        av.setSilentSubtitle(true);
        return;
      }
      if (index !== null) {
        if (kind === 'TEXT') {
          this.subtitleDisabled = false;
          this.selectedTextIndex = index;
          av.setSilentSubtitle(false);
        } else {
          this.selectedAudioIndex = index;
        }
        av.setSelectTrack(kind, index);
      }
    } catch (_e) {
      // ignore
    }
  }

  public getStatsSummary(): string {
    var lines: string[] = [];
    lines.push('Engine: ' + (this.hasNativeAvPlay() ? 'Samsung AVPlay Hardware' : 'HTML5 Preview'));
    lines.push('Mode: ' + (this.compatMode ? 'Compatibility (Letterbox)' : 'Hardware Auto'));
    lines.push('State: ' + (this.isPlaying ? 'Playing' : 'Paused') + '  •  Speed: ' + this.currentSpeed + 'x');
    if (this.currentDurMs > 0) {
      lines.push('Time: ' + formatDurationMs(this.currentPosMs) + ' / ' + formatDurationMs(this.currentDurMs));
    } else {
      lines.push('Stream: Live Broadcast');
    }

    if (this.hasNativeAvPlay()) {
      try {
        var streamInfos = window.webapis!.avplay!.getCurrentStreamInfo() || [];
        for (var i = 0; i < streamInfos.length; i++) {
          var s = streamInfos[i];
          var parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(s.extra_info || '{}') as Record<string, unknown>;
          } catch (_e) {
            parsed = {};
          }
          if (s.type === 'VIDEO') {
            var w = parsed.Width || parsed.width || '?';
            var h = parsed.Height || parsed.height || '?';
            var vc = parsed.Videocodec || parsed.fourCC || 'Video';
            lines.push('Video: ' + w + 'x' + h + ' (' + vc + ')');
          } else if (s.type === 'AUDIO') {
            var ac = parsed.Audiocodec || parsed.fourCC || 'Audio';
            var ch = parsed.channels || '';
            lines.push('Audio: ' + ac + (ch ? ' • ' + ch + 'ch' : ''));
          }
        }
      } catch (_ignored) {
        // stream info unavailable before playing
      }
    } else if (this.fallbackVideo) {
      lines.push(
        'Video: ' +
          (this.fallbackVideo.videoWidth || '?') +
          'x' +
          (this.fallbackVideo.videoHeight || '?')
      );
    }

    if (this.lastSubtitleText) {
      lines.push('Subtitle: ' + this.lastSubtitleText);
    }
    return lines.join('\n');
  }

  public getPositionMs(): number {
    return this.currentPosMs;
  }

  public getDurationMs(): number {
    return this.currentDurMs;
  }

  public close(): void {
    this.openSeq++;
    this.attemptSeq++;
    this.stopStallWatchdog();
    if (this.openCooldownTimer !== null) {
      window.clearTimeout(this.openCooldownTimer);
      this.openCooldownTimer = null;
    }
    if (this.postPlaySeekTimer !== null) {
      window.clearTimeout(this.postPlaySeekTimer);
      this.postPlaySeekTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.completionTimer !== null) {
      window.clearTimeout(this.completionTimer);
      this.completionTimer = null;
    }
    this.currentUrl = '';
    this.isPlaying = false;
    this.pendingSeekMs = 0;
    this.bufferingShown = false;
    this.wasSuspended = false;
    this.wasPlayingBeforeSuspend = false;
    document.body.classList.remove('player-active');

    if (this.hadNativeSession) {
      this.stopAndCloseNative();
    }
    if (this.fallbackVideo) {
      try {
        this.fallbackVideo.pause();
        this.fallbackVideo.removeAttribute('src');
        this.fallbackVideo.load();
      } catch (_e) {
        // ignore
      }
      if (this.fallbackVideo.parentNode) {
        this.fallbackVideo.parentNode.removeChild(this.fallbackVideo);
      }
      this.fallbackVideo = null;
    }
  }
}
