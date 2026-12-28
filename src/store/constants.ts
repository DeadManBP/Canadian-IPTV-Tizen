import { AppSettings, VodSortMode } from '../types';

export const FREE_TV_CANADA_MD_URL =
  'https://raw.githubusercontent.com/Free-TV/IPTV/master/lists/canada.md';

export const IPTV_ORG_CATEGORY_URL =
  'https://iptv-org.github.io/iptv/index.category.m3u';

export const FREE_SOURCES: Array<{
  id: string;
  label: string;
  url: string;
  tag: string;
}> = [
  {
    id: 'freetv_ca',
    label: '🇨🇦 Canada (Free-TV)',
    url: 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8',
    tag: 'canada'
  },
  {
    id: 'iptvorg_ca',
    label: '🇨🇦 Canada (iptv-org)',
    url: 'https://iptv-org.github.io/iptv/countries/ca.m3u',
    tag: ''
  },
  {
    id: 'iptvorg_us',
    label: '🇺🇸 USA (iptv-org)',
    url: 'https://iptv-org.github.io/iptv/countries/us.m3u',
    tag: ''
  },
  {
    id: 'iptvorg_uk',
    label: '🇬🇧 UK (iptv-org)',
    url: 'https://iptv-org.github.io/iptv/countries/uk.m3u',
    tag: ''
  },
  {
    id: 'iptvorg_au',
    label: '🇦🇺 Australia (iptv-org)',
    url: 'https://iptv-org.github.io/iptv/countries/au.m3u',
    tag: ''
  },
  {
    id: 'iptvorg_eng',
    label: '🌐 English Worldwide',
    url: 'https://iptv-org.github.io/iptv/languages/eng.m3u',
    tag: ''
  }
];

export const IPTV_ORG_CATEGORY_ORDER: string[] = [
  'News',
  'Sports',
  'Movies',
  'Entertainment',
  'Documentary',
  'Comedy',
  'Classic',
  'Kids',
  'Animation',
  'Series',
  'Music',
  'Science',
  'Cooking',
  'Lifestyle',
  'Travel',
  'Weather',
  'Business',
  'Education',
  'Culture',
  'Family',
  'Outdoor',
  'Auto',
  'Public',
  'Relax',
  'Legislative',
  'Shop',
  'General'
];

export const DEMO_CHANNELS: Array<{
  name: string;
  subtitle: string;
  url: string;
}> = [
  {
    name: 'Big Buck Bunny • Test Channel',
    subtitle: 'HLS playback sample • On demand',
    url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
  },
  {
    name: 'Unified Streaming • Live Test',
    subtitle: 'Live test signal • Availability may vary',
    url: 'https://demo.unified-streaming.com/k8s/live/stable/live.isml/.m3u8'
  }
];

export const REFRESH_INTERVAL_MS: number[] = [
  60 * 60 * 1000,
  3 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  12 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
  Number.MAX_SAFE_INTEGER
];

export const REFRESH_LABELS: string[] = [
  'Every 1 hour',
  'Every 3 hours',
  'Every 6 hours',
  'Every 12 hours',
  'Every 24 hours',
  'Manual refresh only'
];

export const VOD_SORT_OPTIONS: Array<{
  key: VodSortMode;
  label: string;
  shortLabel: string;
}> = [
  { key: 'latest_releases', label: 'Latest Releases', shortLabel: 'Latest' },
  { key: 'recently_added', label: 'Recently Added', shortLabel: 'Added' },
  { key: 'most_popular', label: 'Most Popular', shortLabel: 'Popular' },
  { key: 'top_rated', label: 'Top Rated (★)', shortLabel: 'Top ★' },
  { key: 'a_z', label: 'Title (A–Z)', shortLabel: 'A–Z' },
  { key: 'z_a', label: 'Title (Z–A)', shortLabel: 'Z–A' },
  { key: 'provider_order', label: 'Provider Order', shortLabel: 'Default' }
];

export const DEFAULT_SETTINGS: AppSettings = {
  catalog_refresh_choice: '2',
  sort_descending: false,
  startup_mode: 'HOME',
  screen_margin_dp: 18,
  live_output_format: 'ts',
  default_compat_decoder: false,
  auto_frame_rate: true,
  inactivity_stop_hours: 4,
  hide_adult_groups: false,
  strip_group_prefixes: false,
  show_player_clock_date: true,
  auto_check_updates: true,
  parental_enabled: false,
  parental_lock_startup: false,
  parental_lock_settings: false,
  parental_pin: ''
};
