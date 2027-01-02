export type NavSection =
  | 'HOME'
  | 'SEARCH'
  | 'GUIDE'
  | 'FREE TV'
  | 'FREE VOD'
  | 'MOVIES'
  | 'SERIES'
  | 'FAVOURITES'
  | 'PROVIDER'
  | 'SETTINGS';

export type PlayerBackTarget = NavSection | 'SERIES_DETAIL';

export type PlaylistType = 'xtream' | 'm3u';
export type OutputFormat = 'ts' | 'm3u8';
export type StartupMode = 'HOME' | 'LAST_SECTION' | 'RESUME_CHANNEL';
export type FavSortMode = 'category' | 'az' | 'za';
export type SubtitleStyleMode = 0 | 1 | 2;
export type VodSortMode =
  | 'latest_releases'
  | 'recently_added'
  | 'most_popular'
  | 'top_rated'
  | 'a_z'
  | 'z_a'
  | 'provider_order';

export interface PlaylistSource {
  id: string;
  name: string;
  type: PlaylistType;
  enabled: boolean;
  server: string;
  user: string;
  pass: string;
  outputFormat: OutputFormat;
  m3uUrl: string;
  epgUrl: string;
  expiryDisplay: string;
  activeCons: string;
  maxCons: string;
  accountStatus: string;
  lastVerifiedAt: number;
}

export interface VodProgressEntry {
  pos: number;
  dur: number;
  ts: number;
  watched: boolean;
}

export interface RecentChannelItem {
  title: string;
  url: string;
}

export interface FavouriteItem {
  name: string;
  url: string;
}

export interface FavouriteMetaEntry {
  logoUrl: string;
  streamId: string;
  sourceLabel: string;
}

export interface AppSettings {
  catalog_refresh_choice: string;
  sort_descending: boolean;
  fav_sort_mode?: FavSortMode;
  startup_mode: StartupMode;
  screen_margin_dp: number;
  live_output_format: OutputFormat;
  default_compat_decoder: boolean;
  auto_frame_rate: boolean;
  inactivity_stop_hours: number;
  hide_adult_groups: boolean;
  strip_group_prefixes: boolean;
  show_player_clock_date: boolean;
  auto_check_updates: boolean;
  sub_pref_lang?: string;
  sub_text_sp?: number;
  sub_style_mode?: SubtitleStyleMode;
  include_fast_free_sources?: boolean;
  free_streams_notice_accepted?: boolean;
  parental_enabled: boolean;
  parental_lock_startup: boolean;
  parental_lock_settings: boolean;
  parental_pin: string;
  movies_sort_mode?: VodSortMode;
  series_sort_mode?: VodSortMode;
  movies_selected_cat?: string;
  series_selected_cat?: string;
  free_selected_category?: string;
  free_selected_language?: string;
  free_submenu_parent?: string;
  last_section?: string;
  last_channel_title?: string;
  last_channel_url?: string;
  last_update_check_at?: number;
  skip_version?: string;
  last_opened_series_id?: string;
  last_opened_series_name?: string;
  last_opened_series_season?: string;
  last_opened_series_back?: NavSection;
}

export interface ChannelItem {
  name: string;
  category: string;
  url: string;
  logo: string;
  streamId: string;
  hasCatchup: boolean;
  epgChannelId: string;
  sourceLabel: string;
  xtreamServer?: string;
  xtreamUser?: string;
  xtreamPass?: string;
  primaryCatId?: string;
}

export interface ProviderCategory {
  id: string;
  name: string;
  count?: number;
}

export interface ProviderLiveCatalog {
  categories: ProviderCategory[];
  channels: ChannelItem[];
  savedAt: number;
}

export interface VodItem {
  id: string;
  name: string;
  category: string;
  url: string;
  logo: string;
  extension: string;
  added: string;
  releaseDate: string;
  rating: string;
  order: string;
  genre: string;
  imdbId?: string;
}

export interface VodSortEntry {
  item: VodItem;
  addedTs: number;
  releaseKey: number;
  releaseYear: number;
  rating10: number;
  popularityScore: number;
  providerOrder: number;
  numericId: number;
  normKey: string;
  displaySubtitle: string;
}

export interface VodCatalog {
  categories: ProviderCategory[];
  items: VodItem[];
  savedAt: number;
  schemaVersion: number;
}

export interface SeriesEpisode {
  id: string;
  episodeNum: number;
  seasonKey: string;
  title: string;
  url: string;
  containerExtension: string;
  durationSec: number;
  plot: string;
  thumb: string;
}

export interface SeriesSeasonData {
  seasonKey: string;
  label: string;
  episodes: SeriesEpisode[];
}

export interface SeriesDetail {
  seriesId: string;
  name: string;
  cover: string;
  plot: string;
  cast: string;
  genre: string;
  rating: string;
  seasons: SeriesSeasonData[];
}

export interface EpgProgramme {
  title: string;
  description: string;
  startStr: string;
  endStr: string;
  startDateTime: string;
  startEpochSec: number;
  endEpochSec: number;
  hasArchive: boolean;
  nowPlaying: boolean;
}

export interface EpgPair {
  now: string;
  next: string;
  nowTime: string;
  fetchedAt: number;
}

export interface FreeTvCatalog {
  channels: ChannelItem[];
  categories: ProviderCategory[];
  catMembership: Record<string, string[]>;
  catCounts: Record<string, number>;
  reachedSources: number;
  includeFast?: boolean;
  channelLangs?: Record<string, string[]>;
  catLangCounts?: Record<string, Array<{ lang: string; count: number }>>;
  savedAt: number;
}

export interface StreamVersionOption {
  name: string;
  url: string;
  sourceLabel: string;
}

export interface SeriesQueueEntry {
  seasonKey: string;
  episode: SeriesEpisode;
}

export interface PlayerSession {
  title: string;
  url: string;
  subtitle?: string;
  streamId?: string;
  isVod?: boolean;
  resumePosMs?: number;
  expectedDurMs?: number;
  compatMode?: boolean;
  channelList?: Array<{ name: string; url: string; streamId?: string; subtitle?: string }>;
  channelIndex?: number;
  seriesNextEpisode?: {
    seriesId: string;
    seriesName: string;
    seasonKey: string;
    episode: SeriesEpisode;
    queue?: SeriesQueueEntry[];
    queueIndex?: number;
  };
  backSection?: PlayerBackTarget;
}

export interface BackupDocumentV1 {
  version: number;
  app: string;
  exportedAt: number;
  settings: Partial<AppSettings>;
  playlists: PlaylistSource[];
  favourites: FavouriteItem[];
  recentChannelsJson: string;
  vodProgressJson: string;
  hiddenGroups: string[];
}

export interface ReleaseUpdateInfo {
  tagName: string;
  version: string;
  releaseUrl: string;
  wgtUrl: string;
  notes: string;
}

export interface AvPlayTrackInfo {
  type: 'VIDEO' | 'AUDIO' | 'TEXT';
  index: number;
  extra_info: string;
}

export interface AvPlayStreamInfo {
  type: 'VIDEO' | 'AUDIO' | 'TEXT';
  index: number;
  extra_info: string;
}

declare global {
  const __APP_VERSION__: string;
  const __GITHUB_REPO__: string;

  interface Window {
    webapis?: {
      avplay?: {
        open(url: string): void;
        close(): void;
        prepare(): void;
        prepareAsync(successCallback: () => void, errorCallback?: (err: unknown) => void): void;
        play(): void;
        stop(): void;
        pause(): void;
        seekTo(milliseconds: number, successCallback?: () => void, errorCallback?: () => void): void;
        jumpForward(milliseconds: number): void;
        jumpBackward(milliseconds: number): void;
        getDuration(): number;
        getCurrentTime(): number;
        getState(): string;
        setListener(listeners: {
          onbufferingstart?: () => void;
          onbufferingprogress?: (percent: number) => void;
          onbufferingcomplete?: () => void;
          onstreamcompleted?: () => void;
          oncurrentplaytime?: (currentTime: number) => void;
          onerror?: (eventType: string) => void;
          onevent?: (eventType: string, eventData: string) => void;
          onsubtitlechange?: (duration: number, text: string, data3?: unknown, data4?: unknown) => void;
        }): void;
        setDisplayRect(x: number, y: number, width: number, height: number): void;
        setDisplayMethod(mode: string): void;
        setStreamingProperty(propertyType: string, param: string): void;
        setTimeoutForBuffering(seconds: number): void;
        setSpeed(speed: number): void;
        getTotalTrackInfo(): AvPlayTrackInfo[];
        getCurrentStreamInfo(): AvPlayStreamInfo[];
        setSelectTrack(type: 'VIDEO' | 'AUDIO' | 'TEXT', index: number): void;
        setSilentSubtitle(on: boolean): void;
        suspend?(): void;
        restore(url?: string, resumeTime?: number, prepare?: boolean): void;
      };
      productinfo?: {
        getSmartTVServerVersion?(): string;
        getModelCode?(): string;
        getRealModel?(): string;
        getFirmware?(): string;
      };
    };
    tizen?: {
      application?: {
        getCurrentApplication(): {
          exit(): void;
        };
      };
      tvinputdevice?: {
        registerKey(keyName: string): void;
        registerKeyBatch?(keyNames: string[], success?: () => void, err?: (e: unknown) => void): void;
        unregisterKey(keyName: string): void;
        getSupportedKeys(): Array<{ name: string; code: number }>;
      };
      systeminfo?: {
        getCapability?(key: string): unknown;
      };
    };
  }
}
