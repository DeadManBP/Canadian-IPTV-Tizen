import {
  AppSettings,
  BackupDocumentV1,
  FavouriteItem,
  FavouriteMetaEntry,
  OutputFormat,
  PlaylistSource,
  RecentChannelItem,
  StartupMode,
  VodProgressEntry,
  VodSortMode
} from '../types';
import { DEFAULT_SETTINGS, REFRESH_INTERVAL_MS } from './constants';

const LS_PREFIX = 'ciptv_v1_';
const IDB_NAME = 'canadian_iptv_tizen_db';
const IDB_VERSION = 1;
const IDB_STORE = 'cache';

function readJsonLocal<T>(key: string, fallback: T): T {
  try {
    var raw = localStorage.getItem(LS_PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch (_e) {
    return fallback;
  }
}

function writeJsonLocal(key: string, val: unknown): void {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(val));
  } catch (_e) {
    // ignore storage pressure
  }
}

export class AppStorage {
  private settings: AppSettings;
  private playlists: PlaylistSource[];
  private favourites: FavouriteItem[];
  private favMeta: Record<string, FavouriteMetaEntry>;
  private recentChannels: RecentChannelItem[];
  private vodProgress: Record<string, VodProgressEntry>;
  private hiddenGroups: string[];
  private db: IDBDatabase | null = null;

  constructor() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, readJsonLocal<Partial<AppSettings>>('settings', {}));
    this.playlists = readJsonLocal<PlaylistSource[]>('playlists', []);
    this.favourites = readJsonLocal<FavouriteItem[]>('favourites', []);
    this.favMeta = readJsonLocal<Record<string, FavouriteMetaEntry>>('fav_meta', {});
    this.recentChannels = readJsonLocal<RecentChannelItem[]>('recents', []);
    this.vodProgress = readJsonLocal<Record<string, VodProgressEntry>>('vod_progress', {});
    this.hiddenGroups = readJsonLocal<string[]>('hidden_groups', []);
  }

  public async init(): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        var req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => {
          this.db = req.result;
          resolve();
        };
        req.onerror = () => resolve();
      } catch (_e) {
        resolve();
      }
    });
  }

  public async getCache<T>(key: string): Promise<T | null> {
    if (!this.db) {
      try {
        var fallbackRaw = localStorage.getItem(LS_PREFIX + 'cache_' + key);
        return fallbackRaw ? (JSON.parse(fallbackRaw) as T) : null;
      } catch (_e) {
        return null;
      }
    }
    return new Promise<T | null>((resolve) => {
      try {
        var tx = this.db!.transaction(IDB_STORE, 'readonly');
        var req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve((req.result as T) || null);
        req.onerror = () => resolve(null);
      } catch (_e) {
        resolve(null);
      }
    });
  }

  public async setCache(key: string, value: unknown): Promise<void> {
    if (!this.db) {
      try {
        localStorage.setItem(LS_PREFIX + 'cache_' + key, JSON.stringify(value));
      } catch (_ignored) {
        // localStorage full on large catalog
      }
      return;
    }
    await new Promise<void>((resolve) => {
      try {
        var tx = this.db!.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_e) {
        resolve();
      }
    });
  }

  public async clearAllCaches(): Promise<void> {
    if (!this.db) return;
    await new Promise<void>((resolve) => {
      try {
        var tx = this.db!.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_e) {
        resolve();
      }
    });
  }

  public getSettings(): AppSettings {
    return this.settings;
  }

  public updateSettings(patch: Partial<AppSettings>): void {
    this.settings = Object.assign({}, this.settings, patch);
    writeJsonLocal('settings', this.settings);
  }

  public getRefreshIntervalMs(): number {
    var choice = parseInt(this.settings.catalog_refresh_choice || '2', 10);
    if (isNaN(choice) || choice < 0) choice = 2;
    if (choice >= REFRESH_INTERVAL_MS.length) choice = REFRESH_INTERVAL_MS.length - 1;
    return REFRESH_INTERVAL_MS[choice];
  }

  public getPlaylists(): PlaylistSource[] {
    return this.playlists.slice();
  }

  public getEnabledPlaylists(): PlaylistSource[] {
    return this.playlists.filter((p) => p.enabled);
  }

  public getPrimaryXtreamSource(): PlaylistSource | null {
    var enabled = this.getEnabledPlaylists();
    for (var i = 0; i < enabled.length; i++) {
      if (enabled[i].type === 'xtream' && enabled[i].server) return enabled[i];
    }
    return null;
  }

  public savePlaylist(source: PlaylistSource): void {
    var idx = -1;
    for (var i = 0; i < this.playlists.length; i++) {
      if (this.playlists[i].id === source.id) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) this.playlists[idx] = source;
    else this.playlists.push(source);
    writeJsonLocal('playlists', this.playlists);
  }

  public deletePlaylist(id: string): void {
    this.playlists = this.playlists.filter((p) => p.id !== id);
    writeJsonLocal('playlists', this.playlists);
  }

  public getFavourites(): FavouriteItem[] {
    return this.favourites.slice();
  }

  public isFavourite(name: string): boolean {
    for (var i = 0; i < this.favourites.length; i++) {
      if (this.favourites[i].name === name) return true;
    }
    return false;
  }

  public setFavourite(
    name: string,
    url: string,
    meta: FavouriteMetaEntry,
    add: boolean
  ): void {
    if (add) {
      var found = false;
      for (var i = 0; i < this.favourites.length; i++) {
        if (this.favourites[i].name === name) {
          this.favourites[i].url = url;
          found = true;
          break;
        }
      }
      if (!found) this.favourites.push({ name: name, url: url });
      this.favMeta[name] = meta;
    } else {
      this.favourites = this.favourites.filter((f) => f.name !== name);
      delete this.favMeta[name];
    }
    writeJsonLocal('favourites', this.favourites);
    writeJsonLocal('fav_meta', this.favMeta);
  }

  public getFavouriteMeta(name: string): FavouriteMetaEntry | null {
    return this.favMeta[name] || null;
  }

  public getRecentChannels(): RecentChannelItem[] {
    return this.recentChannels.slice();
  }

  public pushRecentChannel(title: string, url: string): void {
    if (!title || !url) return;
    var next: RecentChannelItem[] = [{ title: title, url: url }];
    for (var i = 0; i < this.recentChannels.length; i++) {
      if (this.recentChannels[i].url !== url && this.recentChannels[i].title !== title) {
        next.push(this.recentChannels[i]);
      }
      if (next.length >= 5) break;
    }
    this.recentChannels = next;
    writeJsonLocal('recents', this.recentChannels);
  }

  public clearRecents(): void {
    this.recentChannels = [];
    writeJsonLocal('recents', this.recentChannels);
  }

  public getVodProgress(url: string): VodProgressEntry | null {
    return this.vodProgress[url] || null;
  }

  public hasResumePoint(entry: VodProgressEntry | null): boolean {
    if (!entry || entry.watched) return false;
    if (entry.pos < 15000) return false;
    if (entry.dur > 0 && entry.pos >= entry.dur * 0.9) return false;
    return true;
  }

  public getResumeCount(): number {
    var count = 0;
    var keys = Object.keys(this.vodProgress);
    for (var i = 0; i < keys.length; i++) {
      if (this.hasResumePoint(this.vodProgress[keys[i]])) count++;
    }
    return count;
  }

  public saveVodProgress(url: string, posMs: number, durMs: number): void {
    if (!url) return;
    var watched = durMs > 0 && posMs >= durMs * 0.9;
    this.vodProgress[url] = {
      pos: Math.max(0, Math.floor(posMs)),
      dur: Math.max(0, Math.floor(durMs)),
      ts: Date.now(),
      watched: watched
    };
    writeJsonLocal('vod_progress', this.vodProgress);
  }

  public markVodWatched(url: string, watched: boolean, knownDurMs?: number): void {
    if (!url) return;
    var existing = this.vodProgress[url];
    if (watched) {
      var dur = Math.max(
        Math.floor(knownDurMs || 0),
        existing ? existing.dur : 0,
        60000
      );
      this.vodProgress[url] = {
        pos: dur,
        dur: dur,
        ts: Date.now(),
        watched: true
      };
    } else {
      this.vodProgress[url] = {
        pos: 0,
        dur: existing ? existing.dur : 0,
        ts: Date.now(),
        watched: false
      };
    }
    writeJsonLocal('vod_progress', this.vodProgress);
  }

  public getHiddenGroups(): string[] {
    return this.hiddenGroups.slice();
  }

  public isGroupHidden(groupName: string): boolean {
    return this.hiddenGroups.indexOf(groupName) !== -1;
  }

  public setGroupHidden(groupName: string, hide: boolean): void {
    if (!groupName) return;
    if (hide) {
      if (this.hiddenGroups.indexOf(groupName) === -1) {
        this.hiddenGroups.push(groupName);
      }
    } else {
      this.hiddenGroups = this.hiddenGroups.filter((g) => g !== groupName);
    }
    writeJsonLocal('hidden_groups', this.hiddenGroups);
  }

  public getFavSortMode(): 'category' | 'az' | 'za' {
    var mode = this.settings.fav_sort_mode;
    if (mode === 'category' || mode === 'az' || mode === 'za') return mode;
    return this.settings.sort_descending ? 'za' : 'az';
  }

  public setFavSortMode(mode: 'category' | 'az' | 'za'): void {
    this.updateSettings({ fav_sort_mode: mode });
  }

  public getVodSortMode(series: boolean): VodSortMode {
    var mode = series ? this.settings.series_sort_mode : this.settings.movies_sort_mode;
    if (mode) return mode;
    return this.settings.sort_descending ? 'z_a' : 'a_z';
  }

  public setVodSortMode(series: boolean, mode: VodSortMode): void {
    if (series) this.updateSettings({ series_sort_mode: mode });
    else this.updateSettings({ movies_sort_mode: mode });
  }

  public exportBackupJson(): string {
    var doc: BackupDocumentV1 = {
      version: 1,
      app: 'CanadianIPTV',
      exportedAt: Date.now(),
      settings: {
        catalog_refresh_choice: this.settings.catalog_refresh_choice,
        sort_descending: this.settings.sort_descending,
        fav_sort_mode: this.getFavSortMode(),
        startup_mode: this.settings.startup_mode,
        screen_margin_dp: this.settings.screen_margin_dp,
        live_output_format: this.settings.live_output_format,
        default_compat_decoder: this.settings.default_compat_decoder,
        auto_frame_rate: this.settings.auto_frame_rate,
        inactivity_stop_hours: this.settings.inactivity_stop_hours,
        hide_adult_groups: this.settings.hide_adult_groups,
        strip_group_prefixes: this.settings.strip_group_prefixes,
        show_player_clock_date: this.settings.show_player_clock_date,
        auto_check_updates: this.settings.auto_check_updates,
        sub_pref_lang: this.settings.sub_pref_lang || 'eng',
        sub_text_sp: this.settings.sub_text_sp || 24,
        sub_style_mode: this.settings.sub_style_mode || 0,
        include_fast_free_sources: this.settings.include_fast_free_sources,
        free_streams_notice_accepted: this.settings.free_streams_notice_accepted,
        parental_enabled: this.settings.parental_enabled,
        parental_lock_startup: this.settings.parental_lock_startup,
        parental_lock_settings: this.settings.parental_lock_settings,
        parental_pin: this.settings.parental_pin
      },
      playlists: this.playlists,
      favourites: this.favourites,
      recentChannelsJson: JSON.stringify(this.recentChannels),
      vodProgressJson: JSON.stringify(this.vodProgress),
      hiddenGroups: this.hiddenGroups
    };
    return JSON.stringify(doc, null, 2);
  }

  public importBackupJson(rawText: string): { playlists: number; favourites: number } {
    var parsed = JSON.parse(rawText) as Partial<BackupDocumentV1>;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON backup object');
    }

    if (parsed.settings && typeof parsed.settings === 'object') {
      var s = parsed.settings;
      var next: Partial<AppSettings> = {};
      if (typeof s.catalog_refresh_choice === 'string' || typeof s.catalog_refresh_choice === 'number') {
        next.catalog_refresh_choice = String(s.catalog_refresh_choice);
      }
      if (typeof s.sort_descending === 'boolean') next.sort_descending = s.sort_descending;
      if (s.fav_sort_mode === 'category' || s.fav_sort_mode === 'az' || s.fav_sort_mode === 'za') {
        next.fav_sort_mode = s.fav_sort_mode;
      }
      if (s.startup_mode === 'HOME' || s.startup_mode === 'LAST_SECTION' || s.startup_mode === 'RESUME_CHANNEL') {
        next.startup_mode = s.startup_mode as StartupMode;
      }
      if (typeof s.screen_margin_dp === 'number') next.screen_margin_dp = s.screen_margin_dp;
      if (s.live_output_format === 'ts' || s.live_output_format === 'm3u8') {
        next.live_output_format = s.live_output_format as OutputFormat;
      }
      if (typeof s.default_compat_decoder === 'boolean') next.default_compat_decoder = s.default_compat_decoder;
      if (typeof s.auto_frame_rate === 'boolean') next.auto_frame_rate = s.auto_frame_rate;
      if (typeof s.inactivity_stop_hours === 'number') next.inactivity_stop_hours = s.inactivity_stop_hours;
      if (typeof s.hide_adult_groups === 'boolean') next.hide_adult_groups = s.hide_adult_groups;
      if (typeof s.strip_group_prefixes === 'boolean') next.strip_group_prefixes = s.strip_group_prefixes;
      if (typeof s.show_player_clock_date === 'boolean') next.show_player_clock_date = s.show_player_clock_date;
      if (typeof s.auto_check_updates === 'boolean') next.auto_check_updates = s.auto_check_updates;
      if (typeof s.sub_pref_lang === 'string' && s.sub_pref_lang) next.sub_pref_lang = s.sub_pref_lang;
      if (typeof s.sub_text_sp === 'number') next.sub_text_sp = Math.max(14, Math.min(44, s.sub_text_sp));
      if (s.sub_style_mode === 0 || s.sub_style_mode === 1 || s.sub_style_mode === 2) {
        next.sub_style_mode = s.sub_style_mode;
      }
      if (typeof s.include_fast_free_sources === 'boolean') {
        next.include_fast_free_sources = s.include_fast_free_sources;
      }
      if (typeof s.free_streams_notice_accepted === 'boolean') {
        next.free_streams_notice_accepted = s.free_streams_notice_accepted;
      }
      if (typeof s.parental_enabled === 'boolean') next.parental_enabled = s.parental_enabled;
      if (typeof s.parental_lock_startup === 'boolean') next.parental_lock_startup = s.parental_lock_startup;
      if (typeof s.parental_lock_settings === 'boolean') next.parental_lock_settings = s.parental_lock_settings;
      if (typeof s.parental_pin === 'string') next.parental_pin = s.parental_pin;
      this.updateSettings(next);
    }

    if (Array.isArray(parsed.playlists)) {
      this.playlists = parsed.playlists.map((p, idx) => ({
        id: p.id || 'pl_' + Date.now() + '_' + idx,
        name: p.name || 'Imported Playlist',
        type: p.type === 'm3u' ? 'm3u' : 'xtream',
        enabled: p.enabled !== false,
        server: p.server || '',
        user: p.user || '',
        pass: p.pass || '',
        outputFormat: p.outputFormat === 'm3u8' ? 'm3u8' : 'ts',
        m3uUrl: p.m3uUrl || '',
        epgUrl: p.epgUrl || '',
        expiryDisplay: p.expiryDisplay || '',
        activeCons: p.activeCons || '',
        maxCons: p.maxCons || '',
        accountStatus: p.accountStatus || '',
        lastVerifiedAt: typeof p.lastVerifiedAt === 'number' ? p.lastVerifiedAt : 0
      }));
      writeJsonLocal('playlists', this.playlists);
    }

    if (Array.isArray(parsed.favourites)) {
      this.favourites = parsed.favourites
        .filter((f) => f && f.name && f.url)
        .map((f) => ({ name: f.name, url: f.url }));
      for (var fi = 0; fi < this.favourites.length; fi++) {
        var fv = this.favourites[fi];
        var existingMeta = this.favMeta[fv.name];
        if (!existingMeta) {
          var isSeriesId = !/^https?:\/\//i.test(fv.url.trim()) || /\/series\//i.test(fv.url);
          var isMovieUrl = /\/movie\//i.test(fv.url);
          if (isSeriesId) {
            this.favMeta[fv.name] = { logoUrl: '', streamId: fv.url, sourceLabel: 'TV Show' };
          } else if (isMovieUrl) {
            this.favMeta[fv.name] = { logoUrl: '', streamId: '', sourceLabel: 'Movie' };
          }
        }
      }
      writeJsonLocal('favourites', this.favourites);
      writeJsonLocal('fav_meta', this.favMeta);
    }

    if (typeof parsed.recentChannelsJson === 'string' && parsed.recentChannelsJson.length > 0) {
      try {
        var r = JSON.parse(parsed.recentChannelsJson);
        if (Array.isArray(r)) {
          this.recentChannels = r.slice(0, 5);
          writeJsonLocal('recents', this.recentChannels);
        }
      } catch (_ignored) {
        // skip
      }
    }

    if (typeof parsed.vodProgressJson === 'string' && parsed.vodProgressJson.length > 0) {
      try {
        var vp = JSON.parse(parsed.vodProgressJson);
        if (vp && typeof vp === 'object') {
          this.vodProgress = vp as Record<string, VodProgressEntry>;
          writeJsonLocal('vod_progress', this.vodProgress);
        }
      } catch (_ignored) {
        // skip
      }
    }

    if (Array.isArray(parsed.hiddenGroups)) {
      this.hiddenGroups = parsed.hiddenGroups.map((g) => String(g));
      writeJsonLocal('hidden_groups', this.hiddenGroups);
    }

    return {
      playlists: this.playlists.length,
      favourites: this.favourites.length
    };
  }
}
