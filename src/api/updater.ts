import { ReleaseUpdateInfo } from '../types';
import { AppStorage } from '../store/storage';
import { httpGetJson } from './http';

const CHECK_INTERVAL_MS = 6 * 3600 * 1000;

export function compareVersions(a: string, b: string): number {
  var pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  var pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  var len = Math.max(pa.length, pb.length);
  for (var i = 0; i < len; i++) {
    var va = pa[i] || 0;
    var vb = pb[i] || 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

export async function checkGitHubUpdate(
  storage: AppStorage,
  manual: boolean
): Promise<ReleaseUpdateInfo | null> {
  var settings = storage.getSettings();
  if (!manual && !settings.auto_check_updates) return null;
  var lastCheck = settings.last_update_check_at || 0;
  if (!manual && Date.now() - lastCheck < CHECK_INTERVAL_MS) return null;

  storage.updateSettings({ last_update_check_at: Date.now() });

  var apiUrl = 'https://api.github.com/repos/' + __GITHUB_REPO__ + '/releases/latest';
  var rel = await httpGetJson<{
    tag_name?: string;
    html_url?: string;
    body?: string;
    assets?: Array<{ name?: string; browser_download_url?: string }>;
  }>(apiUrl, 10000);

  if (!rel || !rel.tag_name) return null;
  var remoteVer = rel.tag_name.replace(/^v/i, '');
  if (compareVersions(remoteVer, __APP_VERSION__) <= 0) return null;
  if (!manual && settings.skip_version === remoteVer) return null;

  var wgtUrl = '';
  if (Array.isArray(rel.assets)) {
    for (var i = 0; i < rel.assets.length; i++) {
      var asset = rel.assets[i];
      if (asset.name && /\.wgt$/i.test(asset.name) && asset.browser_download_url) {
        wgtUrl = asset.browser_download_url;
        break;
      }
    }
  }

  return {
    tagName: rel.tag_name,
    version: remoteVer,
    releaseUrl: rel.html_url || 'https://github.com/' + __GITHUB_REPO__ + '/releases/latest',
    wgtUrl: wgtUrl,
    notes: (rel.body || '').trim()
  };
}
