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
  private completedHandled = false;
  private fallbackVideo: HTMLVideoElement | null = null;
  private lastSubtitleText = '';

  constructor(events: AvPlayEvents) {
    this.events = events;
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
    try {
      var st = av.getState();
      if (st && st !== 'NONE' && st !== 'IDLE') av.stop();
    } catch (_stopErr) {
      // ignore stop state transition error
    }
    try {
      av.close();
    } catch (_closeErr) {
      // ignore already closed
    }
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
    this.reconnectAttempts = 0;
    this.completedHandled = false;
    this.lastSubtitleText = '';
    this.lastProgressMs = 0;
    this.lastProgressAt = Date.now();
    document.body.classList.add('player-active');

    if (!/^https?:\/\//i.test(cleanUrl)) {
      this.events.onError('Could not play stream — invalid or missing stream URL.');
      return;
    }

    if (this.hasNativeAvPlay()) {
      this.startNativeAvPlay(cleanUrl, this.currentPosMs, compatMode);
    } else {
      this.startFallbackVideo(cleanUrl, this.currentPosMs);
    }
  }

  private startNativeAvPlay(url: string, resumePosMs: number, compat: boolean): void {
    var av = window.webapis!.avplay!;
    try {
      this.stopAndCloseNative();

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
        av.setTimeoutForBuffering(compat ? 18 : 10);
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
          if (this.completedHandled) return;
          this.events.onBuffering(true, 0);
        },
        onbufferingprogress: (pct: number) => {
          if (this.completedHandled) return;
          this.events.onBuffering(true, pct);
        },
        onbufferingcomplete: () => {
          this.reconnectAttempts = 0;
          this.lastProgressAt = Date.now();
          this.events.onBuffering(false, 100);
        },
        oncurrentplaytime: (ms: number) => {
          if (this.completedHandled) return;
          this.currentPosMs = ms;
          if (ms !== this.lastProgressMs) {
            this.lastProgressMs = ms;
            this.lastProgressAt = Date.now();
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
          this.schedulePlaybackCompleted();
        },
        onsubtitlechange: (_dur: number, text: string) => {
          this.lastSubtitleText = (text || '').replace(/<[^>]+>/g, '').trim();
        },
        onerror: (errType: string) => {
          this.handlePlaybackFailure('AVPlay error: ' + this.formatErrorDetail(errType));
        }
      });

      this.events.onBuffering(true, 0);
      av.prepareAsync(
        () => {
          try {
            var seekedBeforePlay = false;
            if (resumePosMs > 0) {
              try {
                av.seekTo(resumePosMs, () => {}, () => {});
                seekedBeforePlay = true;
              } catch (_ignored) {
                seekedBeforePlay = false;
              }
            }
            av.play();
            this.isPlaying = true;
            this.lastProgressAt = Date.now();
            this.events.onStateChange('PLAYING');
            this.startStallWatchdog();
            if (resumePosMs > 0 && !seekedBeforePlay) {
              window.setTimeout(() => {
                if (!this.isPlaying) return;
                try {
                  av.seekTo(resumePosMs, () => {}, () => {});
                } catch (_ignored) {
                  // ignore non-seekable
                }
              }, 250);
            }
          } catch (playErr) {
            this.handlePlaybackFailure(this.formatErrorDetail(playErr));
          }
        },
        (prepErr: unknown) => {
          this.handlePlaybackFailure(this.formatErrorDetail(prepErr) || 'Unable to prepare stream');
        }
      );
    } catch (err) {
      this.handlePlaybackFailure(this.formatErrorDetail(err));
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
    this.events.onBuffering(false, 0);
    this.stopStallWatchdog();
    var attemptLimit = this.lastProgressMs > 0 ? this.maxReconnectAttempts : 1;
    if (this.reconnectAttempts < attemptLimit && this.currentUrl) {
      this.reconnectAttempts++;
      var attempt = this.reconnectAttempts;
      this.events.onReconnect(attempt, attemptLimit);
      var delay = Math.min(8000, attempt * 1200);
      this.reconnectTimer = window.setTimeout(() => {
        if (!this.currentUrl) return;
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
      if (stalledMs > 28000) {
        this.lastProgressAt = now;
        this.handlePlaybackFailure('Stream timed out (no progress for 28s)');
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
    this.stopStallWatchdog();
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
    document.body.classList.remove('player-active');

    this.stopAndCloseNative();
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
