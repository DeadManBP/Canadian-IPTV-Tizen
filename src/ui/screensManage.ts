import { httpGetText } from '../api/http';
import {
  getLanguageLabel,
  SUB_LANG_OPTIONS,
  SUB_SIZE_VALUES,
  SUB_STYLE_LABELS
} from '../api/opensubtitles';
import { checkGitHubUpdate } from '../api/updater';
import { verifyXtreamAccount } from '../api/xtream';
import { REFRESH_LABELS } from '../store/constants';
import { escapeHtml, normalizeServerUrl } from '../store/helpers';
import { AppStorage } from '../store/storage';
import {
  NavSection,
  OutputFormat,
  PlaylistSource,
  PlaylistType,
  StartupMode,
  SubtitleStyleMode
} from '../types';
import {
  showConfirm,
  showFreeStreamsNoticeDialog,
  showMenu,
  showMessage,
  showPinKeypad,
  showPrompt,
  showToast
} from './dialogs';
import { focusElement, TV_KEYS } from './remote';

export interface ManageHost {
  storage: AppStorage;
  contentEl: HTMLElement;
  focusNavRail: () => void;
  navigate: (section: NavSection, opts?: { forceRefresh?: boolean }) => void;
  applyScreenMargins: () => void;
  invalidateCatalogCaches: () => void;
  parentalUnlocked: boolean;
  setParentalUnlocked: (unlocked: boolean) => void;
  sleepLabel: string;
  openSleepTimerDialog: () => Promise<void>;
}

function rewriteShareUrlToDirect(rawUrl: string): string {
  var u = rawUrl.trim();
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;

  // Google Drive share links -> direct download
  if (/^https?:\/\/drive\.google\.com\//i.test(u)) {
    var gdMatch = u.match(/\/file\/d\/([A-Za-z0-9_-]+)/) || u.match(/[?&]id=([A-Za-z0-9_-]+)/);
    if (gdMatch) {
      return 'https://drive.google.com/uc?export=download&id=' + gdMatch[1];
    }
  }

  // Dropbox -> force dl=1
  if (/^https?:\/\/(?:www\.)?dropbox\.com\//i.test(u)) {
    if (/[?&]dl=0\b/i.test(u)) return u.replace(/([?&])dl=0\b/i, '$1dl=1');
    if (!/[?&](?:dl|raw)=1\b/i.test(u)) return u + (u.indexOf('?') === -1 ? '?dl=1' : '&dl=1');
  }

  // GitHub Gist webpage -> raw
  var gistMatch = u.match(/^https?:\/\/gist\.github\.com\/([^/]+\/[a-f0-9]+)(?:\/)?$/i);
  if (gistMatch) {
    return 'https://gist.githubusercontent.com/' + gistMatch[1] + '/raw';
  }

  // GitHub blob -> raw.githubusercontent.com
  var blobMatch = u.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+)$/i);
  if (blobMatch) {
    return 'https://raw.githubusercontent.com/' + blobMatch[1] + '/' + blobMatch[2];
  }

  // Pastebin webpage -> /raw/
  var pbMatch = u.match(/^https?:\/\/(?:www\.)?pastebin\.com\/([A-Za-z0-9]+)$/i);
  if (pbMatch) {
    return 'https://pastebin.com/raw/' + pbMatch[1];
  }

  return u;
}

function resolveRelativeHref(baseUrl: string, href: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  try {
    return new URL(href, baseUrl).toString();
  } catch (_e) {
    var slash = baseUrl.lastIndexOf('/');
    var prefix = slash > 8 ? baseUrl.slice(0, slash + 1) : baseUrl + '/';
    return href.charAt(0) === '/' ? baseUrl.replace(/^(https?:\/\/[^/]+).*$/, '$1') + href : prefix + href;
  }
}

async function fetchBackupTextSmart(rawInputUrl: string): Promise<string> {
  var targetUrl = rewriteShareUrlToDirect(rawInputUrl);
  var raw = await httpGetText(targetUrl, 15000);
  var cleaned = raw.replace(/^\uFEFF/, '').trim();

  if (cleaned.charAt(0) === '<') {
    // 1. Android Canadian IPTV QR setup page -> follow backup.json link automatically
    var androidBackup = cleaned.match(/href=['"]([^'"]*backup\.json)['"]/i);
    if (androidBackup) {
      var nextUrl = resolveRelativeHref(targetUrl, androidBackup[1]);
      cleaned = (await httpGetText(nextUrl, 15000)).replace(/^\uFEFF/, '').trim();
    } else {
      // 2. Python / nginx directory listing -> look for canadian-iptv*.json or single .json file
      var jsonFileMatch =
        cleaned.match(/href=['"]([^'"]*canadian-iptv[^'"]*\.json)['"]/i) ||
        cleaned.match(/href=['"]([^'"]*backup[^'"]*\.json)['"]/i) ||
        cleaned.match(/href=['"]([^'"]+\.json)['"]/i);
      if (jsonFileMatch) {
        var jsonUrl = resolveRelativeHref(targetUrl, jsonFileMatch[1]);
        cleaned = (await httpGetText(jsonUrl, 15000)).replace(/^\uFEFF/, '').trim();
      }
    }
  }

  if (cleaned.charAt(0) === '<') {
    var titleMatch = cleaned.match(/<title[^>]*>([^<]+)<\/title>/i);
    var pageTitle = titleMatch ? ' ("' + titleMatch[1].trim() + '")' : '';
    throw new Error(
      'That URL returned an HTML webpage' +
        pageTitle +
        ' instead of raw JSON.\n\nMake sure to use the Raw / Direct Download URL (or append /backup.json if pointing to Android IPTV QR setup).'
    );
  }
  return cleaned;
}

function runBackupImportFromUrl(host: ManageHost, onDone: () => void): void {
  showPrompt(
    '🌐',
    'Import Backup from URL',
    'Enter your Android QR URL, Steam Deck URL (http://IP:8000), Raw Gist, Dropbox, or Google Drive link:',
    'http://',
    { placeholder: 'http://192.168.x.x:8000/canadian-iptv-backup.json', confirmLabel: 'Download & Restore' }
  ).then((url) => {
    if (!url || !url.trim()) return;
    showToast('Downloading backup…');
    fetchBackupTextSmart(url)
      .then((txt) => {
        var res = host.storage.importBackupJson(txt);
        host.invalidateCatalogCaches();
        host.applyScreenMargins();
        if (res.playlists > 0) {
          showConfirm(
            '✓',
            'Backup Restored',
            'Restored ' + res.playlists + ' playlist(s) and ' + res.favourites + ' favourite(s).\n\nOpen TV Guide now to load your channels?',
            '▶  Open TV Guide',
            'Stay Here'
          ).then((goGuide) => {
            if (goGuide) host.navigate('GUIDE', { forceRefresh: true });
            else onDone();
          });
        } else {
          showMessage('✓', 'Backup Restored', 'Restored settings and ' + res.favourites + ' favourite(s).').then(onDone);
        }
      })
      .catch((err) => {
        showMessage(
          '✕',
          'Import Failed',
          'Could not import backup from URL:\n' + (err instanceof Error ? err.message : String(err))
        );
      });
  });
}

function runBackupImportFromPaste(host: ManageHost, onDone: () => void): void {
  showPrompt(
    '📋',
    'Paste Backup JSON',
    'Tip: Use Apps2Samsung on your Samsung S25 FE as a remote keyboard to paste your canadian-iptv-backup.json text directly:',
    '',
    { multiline: true, placeholder: '{"version":1,"app":"CanadianIPTV",...}', confirmLabel: 'Restore Backup' }
  ).then((raw) => {
    if (!raw || !raw.trim()) return;
    try {
      var res = host.storage.importBackupJson(raw.trim());
      host.invalidateCatalogCaches();
      host.applyScreenMargins();
      showMessage(
        '✓',
        'Backup Restored',
        'Restored ' + res.playlists + ' playlist(s) and ' + res.favourites + ' favourite(s).'
      ).then(onDone);
    } catch (err) {
      showMessage(
        '✕',
        'Invalid JSON',
        'Could not parse backup JSON:\n' + (err instanceof Error ? err.message : String(err))
      );
    }
  });
}

function runBackupExport(host: ManageHost): void {
  var json = host.storage.exportBackupJson();
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(json).catch(() => undefined);
  }
  showPrompt(
    '📄',
    'Export Backup JSON (v1 Android Compatible)',
    'Copy or save this JSON as canadian-iptv-backup.json:',
    json,
    { multiline: true, confirmLabel: 'Done' }
  );
}

export function renderSourcesScreen(host: ManageHost): void {
  var playlists = host.storage.getPlaylists();
  var selectedId = playlists[0] ? playlists[0].id : '__NEW__';
  var formType: PlaylistType = playlists[0] ? playlists[0].type : 'xtream';
  var formFormat: OutputFormat =
    playlists[0] ? playlists[0].outputFormat : host.storage.getSettings().live_output_format || 'ts';
  var showPassword = false;

  var grid = document.createElement('div');
  grid.className = 'sources-grid';

  var leftPane = document.createElement('div');
  leftPane.className = 'sources-left';
  var rightPane = document.createElement('div');
  rightPane.className = 'sources-right';

  grid.appendChild(leftPane);
  grid.appendChild(rightPane);
  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(grid);

  var renderLeftList = () => {
    playlists = host.storage.getPlaylists();
    leftPane.innerHTML =
      '<div class="page-section-tag">SOURCES & PLAYLISTS</div>' +
      '<div class="page-heading" style="font-size:21px;margin-bottom:12px;">Saved Accounts</div>';

    var newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'action-row' + (selectedId === '__NEW__' ? ' active' : '');
    newBtn.innerHTML =
      '<div><div class="action-row-title">+ Add New Playlist / Account</div>' +
      '<div class="action-row-sub">Xtream Codes or M3U / M3U8</div></div>';
    newBtn.addEventListener('click', () => {
      selectedId = '__NEW__';
      formType = 'xtream';
      formFormat = host.storage.getSettings().live_output_format || 'ts';
      renderLeftList();
      renderEditor();
    });
    var leftButtons: HTMLElement[] = [newBtn];
    leftPane.appendChild(newBtn);

    for (var i = 0; i < playlists.length; i++) {
      ((p: PlaylistSource) => {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'action-row';
        if (selectedId === p.id) btn.style.borderColor = '#dc303a';
        var badge = p.enabled ? 'ACTIVE' : 'PAUSED';
        var metaParts: string[] = [p.type.toUpperCase()];
        if (p.expiryDisplay) metaParts.push('Exp: ' + p.expiryDisplay);
        if (p.activeCons || p.maxCons) metaParts.push(p.activeCons + '/' + p.maxCons + ' conn');
        btn.innerHTML =
          '<div style="min-width:0;"><div class="action-row-title">' +
          escapeHtml((p.enabled ? '★ ' : '[PAUSED] ') + p.name) +
          '</div><div class="action-row-sub">' +
          escapeHtml(metaParts.join(' • ')) +
          '</div></div><div class="action-row-badge">' +
          badge +
          '</div>';
        btn.addEventListener('click', () => {
          selectedId = p.id;
          formType = p.type;
          formFormat = p.outputFormat || 'ts';
          renderLeftList();
          renderEditor();
        });
        leftButtons.push(btn);
        leftPane.appendChild(btn);
      })(playlists[i]);
    }

    for (var li = 0; li < leftButtons.length; li++) {
      ((lIdx: number, b: HTMLElement) => {
        b.addEventListener('keydown', (e: KeyboardEvent) => {
          var code = e.keyCode || e.which;
          if (code === TV_KEYS.LEFT) {
            e.preventDefault();
            e.stopPropagation();
            host.focusNavRail();
          } else if (code === TV_KEYS.RIGHT) {
            e.preventDefault();
            e.stopPropagation();
            focusElement(rightPane.querySelector('button, input') as HTMLElement);
          } else if (code === TV_KEYS.UP) {
            e.preventDefault();
            e.stopPropagation();
            if (lIdx > 0) {
              focusElement(leftButtons[lIdx - 1]);
              leftButtons[lIdx - 1].scrollIntoView({ block: 'nearest' });
            }
          } else if (code === TV_KEYS.DOWN) {
            e.preventDefault();
            e.stopPropagation();
            if (lIdx < leftButtons.length - 1) {
              focusElement(leftButtons[lIdx + 1]);
              leftButtons[lIdx + 1].scrollIntoView({ block: 'nearest' });
            }
          }
        });
      })(li, leftButtons[li]);
    }
  };

  var renderEditor = () => {
    var existing = playlists.find((x) => x.id === selectedId) || null;
    var nameVal = existing ? existing.name : '';
    var serverVal = existing ? existing.server : '';
    var userVal = existing ? existing.user : '';
    var passVal = existing ? existing.pass : '';
    var m3uVal = existing ? existing.m3uUrl : '';
    var epgVal = existing ? existing.epgUrl : '';

    rightPane.innerHTML =
      '<div class="page-heading" style="font-size:22px;margin-bottom:6px;">' +
      (existing ? 'Edit Source: ' + escapeHtml(existing.name) : 'New IPTV Source') +
      '</div>' +
      '<div class="page-subtitle" style="margin-bottom:14px;">Tip: Use Apps2Samsung Remote Keyboard on your Samsung S25 FE to type URLs & passwords quickly.</div>';

    var typeRow = document.createElement('div');
    typeRow.className = 'inline-btn-group';
    typeRow.style.marginBottom = '12px';
    var xtBtn = document.createElement('button');
    xtBtn.type = 'button';
    xtBtn.className = 'tv-btn' + (formType === 'xtream' ? ' active' : '');
    xtBtn.textContent = 'Xtream Codes API';
    var m3Btn = document.createElement('button');
    m3Btn.type = 'button';
    m3Btn.className = 'tv-btn' + (formType === 'm3u' ? ' active' : '');
    m3Btn.textContent = 'M3U / M3U8 URL';
    xtBtn.addEventListener('click', () => {
      formType = 'xtream';
      renderEditor();
    });
    m3Btn.addEventListener('click', () => {
      formType = 'm3u';
      renderEditor();
    });
    typeRow.appendChild(xtBtn);
    typeRow.appendChild(m3Btn);
    rightPane.appendChild(typeRow);

    var makeField = (label: string, val: string, placeholder: string, type?: string): HTMLInputElement => {
      var wrap = document.createElement('div');
      wrap.className = 'form-field';
      var lbl = document.createElement('label');
      lbl.className = 'form-label';
      lbl.textContent = label;
      var inp = document.createElement('input');
      inp.type = type || 'text';
      inp.className = 'tv-input';
      inp.value = val;
      inp.placeholder = placeholder;
      wrap.appendChild(lbl);
      wrap.appendChild(inp);
      rightPane.appendChild(wrap);
      return inp;
    };

    var nameInp = makeField('Display Name', nameVal, 'My Provider');
    var serverInp: HTMLInputElement | null = null;
    var userInp: HTMLInputElement | null = null;
    var passInp: HTMLInputElement | null = null;
    var m3uInp: HTMLInputElement | null = null;
    var epgInp: HTMLInputElement | null = null;

    if (formType === 'xtream') {
      serverInp = makeField('Server Host / Portal URL', serverVal, 'http://example.com:8080');
      userInp = makeField('Username', userVal, 'Username');
      passInp = makeField('Password', passVal, 'Password', showPassword ? 'text' : 'password');

      var pwRow = document.createElement('div');
      pwRow.className = 'inline-btn-group';
      var togglePwBtn = document.createElement('button');
      togglePwBtn.type = 'button';
      togglePwBtn.className = 'tv-btn muted';
      togglePwBtn.textContent = showPassword ? '🙈 Hide Password' : '👁 Show Password';
      togglePwBtn.addEventListener('click', () => {
        showPassword = !showPassword;
        if (passInp) passInp.type = showPassword ? 'text' : 'password';
        togglePwBtn.textContent = showPassword ? '🙈 Hide Password' : '👁 Show Password';
      });
      var fmtBtn = document.createElement('button');
      fmtBtn.type = 'button';
      fmtBtn.className = 'tv-btn';
      fmtBtn.textContent = 'Format: ' + (formFormat === 'm3u8' ? 'HLS (.m3u8)' : 'MPEG-TS (.ts)');
      fmtBtn.addEventListener('click', () => {
        formFormat = formFormat === 'ts' ? 'm3u8' : 'ts';
        fmtBtn.textContent = 'Format: ' + (formFormat === 'm3u8' ? 'HLS (.m3u8)' : 'MPEG-TS (.ts)');
      });
      pwRow.appendChild(togglePwBtn);
      pwRow.appendChild(fmtBtn);
      rightPane.appendChild(pwRow);
    } else {
      m3uInp = makeField('M3U / M3U8 URL', m3uVal, 'http://example.com/playlist.m3u');
      epgInp = makeField('XMLTV EPG URL (Optional)', epgVal, 'http://example.com/epg.xml');
    }

    var saveActions = document.createElement('div');
    saveActions.className = 'inline-btn-group';
    saveActions.style.marginTop = '12px';

    var saveAndLoadBtn = document.createElement('button');
    saveAndLoadBtn.type = 'button';
    saveAndLoadBtn.className = 'tv-btn primary';
    saveAndLoadBtn.textContent = '▶  Save & Load Channels';

    var saveOnlyBtn = document.createElement('button');
    saveOnlyBtn.type = 'button';
    saveOnlyBtn.className = 'tv-btn';
    saveOnlyBtn.textContent = '💾  Save Only';

    saveActions.appendChild(saveAndLoadBtn);
    saveActions.appendChild(saveOnlyBtn);

    if (existing) {
      var pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.className = 'tv-btn muted';
      pauseBtn.textContent = existing.enabled ? '⏸ Pause Source' : '▶ Enable Source';
      pauseBtn.addEventListener('click', () => {
        existing!.enabled = !existing!.enabled;
        host.storage.savePlaylist(existing!);
        host.invalidateCatalogCaches();
        renderLeftList();
        renderEditor();
      });
      saveActions.appendChild(pauseBtn);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tv-btn muted';
      delBtn.textContent = '🗑 Delete';
      delBtn.addEventListener('click', () => {
        showConfirm('🗑', 'Delete Source?', 'Remove "' + existing!.name + '" from saved accounts?', 'Delete').then((ok) => {
          if (!ok) return;
          host.storage.deletePlaylist(existing!.id);
          host.invalidateCatalogCaches();
          selectedId = '__NEW__';
          renderLeftList();
          renderEditor();
        });
      });
      saveActions.appendChild(delBtn);
    }

    rightPane.appendChild(saveActions);

    var collectAndSave = async (loadAfter: boolean) => {
      var dispName = nameInp.value.trim() || (formType === 'xtream' ? 'Xtream Account' : 'M3U Playlist');
      var src: PlaylistSource = {
        id: existing ? existing.id : 'src_' + Date.now(),
        name: dispName,
        type: formType,
        enabled: existing ? existing.enabled : true,
        server: serverInp ? normalizeServerUrl(serverInp.value) : '',
        user: userInp ? userInp.value.trim() : '',
        pass: passInp ? passInp.value.trim() : '',
        outputFormat: formFormat,
        m3uUrl: m3uInp ? m3uInp.value.trim() : '',
        epgUrl: epgInp ? epgInp.value.trim() : '',
        expiryDisplay: existing ? existing.expiryDisplay : '',
        activeCons: existing ? existing.activeCons : '',
        maxCons: existing ? existing.maxCons : '',
        accountStatus: existing ? existing.accountStatus : '',
        lastVerifiedAt: existing ? existing.lastVerifiedAt : 0
      };

      if (formType === 'xtream') {
        if (!src.server || !src.user || !src.pass) {
          showToast('Enter server URL, username, and password');
          return;
        }
        if (loadAfter) {
          showToast('Verifying Xtream account…');
          try {
            var info = await verifyXtreamAccount(src.server, src.user, src.pass);
            src.server = info.serverNormalized;
            src.accountStatus = info.status;
            src.expiryDisplay = info.expiryDisplay;
            src.activeCons = info.activeCons;
            src.maxCons = info.maxCons;
            src.lastVerifiedAt = Date.now();
          } catch (err) {
            showMessage(
              '✕',
              'Verification Failed',
              err instanceof Error ? err.message : String(err)
            );
            return;
          }
        }
      } else if (!src.m3uUrl) {
        showToast('Enter a valid M3U playlist URL');
        return;
      }

      src.enabled = true;
      host.storage.savePlaylist(src);
      host.invalidateCatalogCaches();
      selectedId = src.id;
      showToast('Saved "' + src.name + '"');

      if (loadAfter) {
        host.navigate('GUIDE', { forceRefresh: true });
      } else {
        renderLeftList();
        renderEditor();
      }
    };

    saveAndLoadBtn.addEventListener('click', () => collectAndSave(true));
    saveOnlyBtn.addEventListener('click', () => collectAndSave(false));

    // Backup & Transfer section (Android compatible)
    var div = document.createElement('div');
    div.className = 'nav-divider';
    div.style.margin = '22px 0 16px 0';
    rightPane.appendChild(div);

    var bkHeading = document.createElement('div');
    bkHeading.innerHTML =
      '<div class="page-section-tag">BACKUP & TRANSFER (ANDROID COMPATIBLE)</div>' +
      '<div class="page-subtitle" style="margin-bottom:10px;">Import your canadian-iptv-backup.json directly from Android IPTV via Steam Deck LAN URL or pasted JSON.</div>';
    rightPane.appendChild(bkHeading);

    var bkBtns = document.createElement('div');
    bkBtns.className = 'inline-btn-group';
    var urlBtn = document.createElement('button');
    urlBtn.type = 'button';
    urlBtn.className = 'tv-btn';
    urlBtn.textContent = '🌐  Import Backup URL';
    urlBtn.addEventListener('click', () => runBackupImportFromUrl(host, () => renderSourcesScreen(host)));

    var pasteBtn = document.createElement('button');
    pasteBtn.type = 'button';
    pasteBtn.className = 'tv-btn';
    pasteBtn.textContent = '📋  Paste Backup JSON';
    pasteBtn.addEventListener('click', () => runBackupImportFromPaste(host, () => renderSourcesScreen(host)));

    var fileInp = document.createElement('input');
    fileInp.type = 'file';
    fileInp.accept = '.json,application/json';
    fileInp.style.display = 'none';
    fileInp.addEventListener('change', () => {
      var file = fileInp.files && fileInp.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = () => {
        try {
          var res = host.storage.importBackupJson(String(reader.result || ''));
          host.invalidateCatalogCaches();
          host.applyScreenMargins();
          showMessage(
            '✓',
            'Backup Restored',
            'Restored ' + res.playlists + ' playlist(s) and ' + res.favourites + ' favourite(s).'
          ).then(() => renderSourcesScreen(host));
        } catch (err) {
          showMessage('✕', 'Invalid JSON File', err instanceof Error ? err.message : String(err));
        }
      };
      reader.readAsText(file);
    });

    var fileBtn = document.createElement('button');
    fileBtn.type = 'button';
    fileBtn.className = 'tv-btn muted';
    fileBtn.textContent = '📂  Restore .json File';
    fileBtn.addEventListener('click', () => fileInp.click());

    var expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'tv-btn muted';
    expBtn.textContent = '📄  View / Export Backup JSON';
    expBtn.addEventListener('click', () => runBackupExport(host));

    bkBtns.appendChild(urlBtn);
    bkBtns.appendChild(pasteBtn);
    bkBtns.appendChild(fileBtn);
    bkBtns.appendChild(expBtn);
    bkBtns.appendChild(fileInp);
    rightPane.appendChild(bkBtns);
  };

  renderLeftList();
  renderEditor();
  focusElement(leftPane.querySelector('.action-row') as HTMLElement);
}

export function renderSettingsScreen(host: ManageHost): void {
  var settings = host.storage.getSettings();
  if (
    settings.parental_enabled &&
    settings.parental_lock_settings &&
    settings.parental_pin &&
    !host.parentalUnlocked
  ) {
    showPinKeypad('Unlock Settings', 'Enter your 4-digit PIN to open Settings.').then((pin) => {
      if (pin === settings.parental_pin) {
        host.setParentalUnlocked(true);
        drawSettingsList(host);
      } else {
        if (pin !== null) showToast('Incorrect PIN');
        host.navigate('HOME');
      }
    });
    return;
  }
  drawSettingsList(host);
}

function drawSettingsList(host: ManageHost): void {
  var s = host.storage.getSettings();
  var wrap = document.createElement('div');
  wrap.className = 'page-scroll';

  var header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML =
    '<div><div class="page-section-tag">SETTINGS</div><div class="page-heading">App & TV Preferences</div>' +
    '<div class="page-subtitle">Version ' +
    escapeHtml(__APP_VERSION__) +
    ' • Target: Samsung Tizen 5.0+ (UN50TU7000)</div></div>';
  wrap.appendChild(header);

  var refIdx = Math.max(0, Math.min(5, parseInt(s.catalog_refresh_choice || '2', 10) || 2));
  var marginOptions = [0, 8, 12, 18, 24, 32];
  var startupLabels: Record<StartupMode, string> = {
    HOME: 'Home Screen',
    LAST_SECTION: 'Last Visited Section',
    RESUME_CHANNEL: 'Auto-Resume Last Channel'
  };

  var rows: Array<{ title: string; sub: string; badge: string; onSelect: () => void }> = [
    {
      title: 'Check for App Updates',
      sub: 'Check DeadManBP/Canadian-IPTV-Tizen on GitHub Releases (install updates via Apps2Samsung on S25 FE)',
      badge: 'v' + __APP_VERSION__,
      onSelect: () => {
        showToast('Checking GitHub Releases…');
        checkGitHubUpdate(host.storage, true)
          .then((upd) => {
            if (!upd) {
              showMessage('✓', 'Up to Date', 'You are running the latest version (' + __APP_VERSION__ + ').');
            } else {
              showMessage(
                '★',
                'Update Available: v' + upd.version,
                'A new release is available (' +
                  upd.tagName +
                  ').\n\nOpen Apps2Samsung on your Samsung S25 FE and tap Update on Canadian IPTV (or select the new .wgt from your GitHub repository).'
              );
            }
          })
          .catch((err) => {
            showMessage('✕', 'Update Check Failed', err instanceof Error ? err.message : String(err));
          });
      }
    },
    {
      title: 'Startup Behavior',
      sub: 'Screen or stream opened when the TV app launches',
      badge: startupLabels[s.startup_mode] || 'Home Screen',
      onSelect: () => {
        var modes: StartupMode[] = ['HOME', 'LAST_SECTION', 'RESUME_CHANNEL'];
        showMenu(
          '🚀',
          'Startup Behavior',
          modes.map((m) => ({ label: startupLabels[m], checked: s.startup_mode === m }))
        ).then((idx) => {
          if (idx !== null) {
            host.storage.updateSettings({ startup_mode: modes[idx] });
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Screen Overscan Margin',
      sub: 'Adjust safe-area padding around TV bezel edges',
      badge: s.screen_margin_dp + ' px',
      onSelect: () => {
        showMenu(
          '📐',
          'Screen Safe-Area Margin',
          marginOptions.map((m) => ({ label: m + ' px', checked: s.screen_margin_dp === m }))
        ).then((idx) => {
          if (idx !== null) {
            host.storage.updateSettings({ screen_margin_dp: marginOptions[idx] });
            host.applyScreenMargins();
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Default Live Stream Format',
      sub: 'Preferred container when playing Xtream live TV channels',
      badge: s.live_output_format === 'm3u8' ? 'HLS (.m3u8)' : 'MPEG-TS (.ts)',
      onSelect: () => {
        var next: OutputFormat = s.live_output_format === 'ts' ? 'm3u8' : 'ts';
        host.storage.updateSettings({ live_output_format: next });
        host.invalidateCatalogCaches();
        drawSettingsList(host);
      }
    },
    {
      title: 'Default Decoder Mode',
      sub: 'Hardware Fullscreen AVPlay vs Compatibility Letterbox & Extended Buffer',
      badge: s.default_compat_decoder ? 'Compatibility' : 'Hardware Auto',
      onSelect: () => {
        host.storage.updateSettings({ default_compat_decoder: !s.default_compat_decoder });
        drawSettingsList(host);
      }
    },
    {
      title: 'Preferred Subtitle Language',
      sub: 'Filter OpenSubtitles v3 search results (zero-login)',
      badge: getLanguageLabel(s.sub_pref_lang || 'eng'),
      onSelect: () => {
        var curLang = (s.sub_pref_lang || 'eng').toLowerCase();
        showMenu(
          '🌐',
          'Preferred Subtitle Language',
          SUB_LANG_OPTIONS.map((o) => ({
            label: o.label,
            checked: o.code === curLang
          }))
        ).then((idx) => {
          if (idx !== null && SUB_LANG_OPTIONS[idx]) {
            host.storage.updateSettings({ sub_pref_lang: SUB_LANG_OPTIONS[idx].code });
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Subtitle Text Size',
      sub: 'Caption font size used for OpenSubtitles v3 overlays',
      badge: (s.sub_text_sp || 24) + ' sp',
      onSelect: () => {
        var curSp = s.sub_text_sp || 24;
        showMenu(
          'Aa',
          'Subtitle Text Size',
          SUB_SIZE_VALUES.map((v) => ({
            label: v + ' sp' + (v === 24 ? ' (Default)' : ''),
            checked: v === curSp
          }))
        ).then((idx) => {
          if (idx !== null && SUB_SIZE_VALUES[idx]) {
            host.storage.updateSettings({ sub_text_sp: SUB_SIZE_VALUES[idx] });
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Subtitle Appearance Style',
      sub: 'Outline, dark background box, or yellow cinema captions',
      badge: SUB_STYLE_LABELS[Math.max(0, Math.min(2, s.sub_style_mode || 0))],
      onSelect: () => {
        var curStyle = Math.max(0, Math.min(2, s.sub_style_mode || 0));
        showMenu(
          '🎨',
          'Subtitle Appearance Style',
          SUB_STYLE_LABELS.map((lbl, idx) => ({
            label: lbl,
            checked: idx === curStyle
          }))
        ).then((idx) => {
          if (idx === 0 || idx === 1 || idx === 2) {
            host.storage.updateSettings({ sub_style_mode: idx as SubtitleStyleMode });
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Catalogue Refresh Interval',
      sub: 'How often saved playlists check for channel & VOD updates',
      badge: REFRESH_LABELS[refIdx],
      onSelect: () => {
        showMenu(
          '↻',
          'Catalogue Refresh Interval',
          REFRESH_LABELS.map((l, idx) => ({ label: l, checked: idx === refIdx }))
        ).then((idx) => {
          if (idx !== null) {
            host.storage.updateSettings({ catalog_refresh_choice: String(idx) });
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Sleep Timer',
      sub: 'Automatically stop playback after a set duration',
      badge: host.sleepLabel || 'Off',
      onSelect: () => host.openSleepTimerDialog().then(() => drawSettingsList(host))
    },
    {
      title: 'Inactivity Auto-Stop',
      sub: 'Stop stream if remote has not been pressed for several hours',
      badge: s.inactivity_stop_hours > 0 ? s.inactivity_stop_hours + ' hours' : 'Off',
      onSelect: () => {
        var vals = [0, 2, 4, 6, 8];
        showMenu(
          '⏱',
          'Inactivity Auto-Stop',
          vals.map((v) => ({
            label: v === 0 ? 'Off (Never Auto-Stop)' : v + ' Hours',
            checked: s.inactivity_stop_hours === v
          }))
        ).then((idx) => {
          if (idx !== null) {
            host.storage.updateSettings({ inactivity_stop_hours: vals[idx] });
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Hide Adult Categories',
      sub: 'Automatically filter adult groups across Live TV, Movies, and Series',
      badge: s.hide_adult_groups ? 'ON' : 'OFF',
      onSelect: () => {
        host.storage.updateSettings({ hide_adult_groups: !s.hide_adult_groups });
        host.invalidateCatalogCaches();
        drawSettingsList(host);
      }
    },
    {
      title: 'Strip Group Prefix Tags',
      sub: 'Clean up tags like CA | or [US] from category names',
      badge: s.strip_group_prefixes ? 'ON' : 'OFF',
      onSelect: () => {
        host.storage.updateSettings({ strip_group_prefixes: !s.strip_group_prefixes });
        host.invalidateCatalogCaches();
        drawSettingsList(host);
      }
    },
    {
      title: 'Free TV Community FAST Sources',
      sub: 'Include categorized Pluto TV, Samsung TV Plus, Plex, Roku & Xumo (Excludes DRM Tubi)',
      badge: s.include_fast_free_sources ? 'ALL OPEN + FAST' : 'PUBLIC / FTA ONLY',
      onSelect: () => {
        var nextFast = !s.include_fast_free_sources;
        host.storage.updateSettings({
          include_fast_free_sources: nextFast,
          free_streams_notice_accepted: true
        });
        host.invalidateCatalogCaches();
        showToast(nextFast ? 'Free TV: All Open + FAST enabled' : 'Free TV: Public / FTA only');
        drawSettingsList(host);
      }
    },
    {
      title: 'Free Streams & Open Sources Notice',
      sub: 'View disclaimer on open/free sources & FAST Terms of Use',
      badge: 'VIEW NOTICE',
      onSelect: () => {
        showFreeStreamsNoticeDialog(!!s.include_fast_free_sources, false).then((choice) => {
          if (choice !== null) {
            host.storage.updateSettings({
              include_fast_free_sources: choice,
              free_streams_notice_accepted: true
            });
            host.invalidateCatalogCaches();
            showToast(choice ? 'Free TV: All Open + FAST enabled' : 'Free TV: Public / FTA only');
            drawSettingsList(host);
          }
        });
      }
    },
    {
      title: 'Show Clock & Date in Player',
      sub: 'Display subtle corner time while watching',
      badge: s.show_player_clock_date ? 'ON' : 'OFF',
      onSelect: () => {
        host.storage.updateSettings({ show_player_clock_date: !s.show_player_clock_date });
        drawSettingsList(host);
      }
    },
    {
      title: 'Auto-Check GitHub Updates',
      sub: 'Check latest release banner every 6 hours on launch',
      badge: s.auto_check_updates ? 'ON' : 'OFF',
      onSelect: () => {
        host.storage.updateSettings({ auto_check_updates: !s.auto_check_updates });
        drawSettingsList(host);
      }
    },
    {
      title: 'Manage Hidden Groups',
      sub: 'Restore categories you hid from the TV Guide',
      badge: String(host.storage.getHiddenGroups().length),
      onSelect: () => openHiddenGroupsManager(host, () => drawSettingsList(host))
    },
    {
      title: 'Parental Controls & 4-Digit PIN',
      sub: 'Lock app startup or Settings behind a 4-digit TV PIN',
      badge: s.parental_enabled ? 'ENABLED' : 'OFF',
      onSelect: () => openParentalSettingsMenu(host, () => drawSettingsList(host))
    },
    {
      title: 'Backup & Restore',
      sub: 'Export or import canadian-iptv-backup.json between Android & Tizen',
      badge: 'JSON',
      onSelect: () => {
        showMenu('💾', 'Backup & Restore', [
          { label: '🌐  Import Backup from URL' },
          { label: '📋  Paste Backup JSON' },
          { label: '📄  View / Export Backup JSON' }
        ]).then((idx) => {
          if (idx === 0) runBackupImportFromUrl(host, () => drawSettingsList(host));
          else if (idx === 1) runBackupImportFromPaste(host, () => drawSettingsList(host));
          else if (idx === 2) runBackupExport(host);
        });
      }
    },
    {
      title: 'Clear Cached Catalogues',
      sub: 'Force fresh channel, EPG, Free TV, and VOD download on next open',
      badge: 'CLEAR',
      onSelect: () => {
        host.storage.clearAllCaches().then(() => {
          host.invalidateCatalogCaches();
          showToast('All cached catalogues cleared');
        });
      }
    }
  ];

  var settingBtns: HTMLElement[] = [];
  for (var i = 0; i < rows.length; i++) {
    ((r: (typeof rows)[0], rIdx: number) => {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'action-row';
      btn.innerHTML =
        '<div><div class="action-row-title">' +
        escapeHtml(r.title) +
        '</div><div class="action-row-sub">' +
        escapeHtml(r.sub) +
        '</div></div><div class="action-row-badge">' +
        escapeHtml(r.badge) +
        '</div>';
      btn.addEventListener('click', r.onSelect);
      btn.addEventListener('keydown', (e: KeyboardEvent) => {
        var code = e.keyCode || e.which;
        if (code === TV_KEYS.LEFT) {
          e.preventDefault();
          e.stopPropagation();
          host.focusNavRail();
        } else if (code === TV_KEYS.UP) {
          e.preventDefault();
          e.stopPropagation();
          if (rIdx > 0) {
            focusElement(settingBtns[rIdx - 1]);
            settingBtns[rIdx - 1].scrollIntoView({ block: 'nearest' });
          }
        } else if (code === TV_KEYS.DOWN) {
          e.preventDefault();
          e.stopPropagation();
          if (rIdx < settingBtns.length - 1) {
            focusElement(settingBtns[rIdx + 1]);
            settingBtns[rIdx + 1].scrollIntoView({ block: 'nearest' });
          }
        }
      });
      settingBtns.push(btn);
      wrap.appendChild(btn);
    })(rows[i], i);
  }

  host.contentEl.innerHTML = '';
  host.contentEl.appendChild(wrap);
  focusElement(wrap.querySelector('.action-row') as HTMLElement);
}

function openHiddenGroupsManager(host: ManageHost, onDone: () => void): void {
  var hidden = host.storage.getHiddenGroups();
  if (hidden.length === 0) {
    showMessage('👁', 'Hidden Groups', 'No TV Guide groups are currently hidden.').then(onDone);
    return;
  }
  var opts: Array<{ label: string; badge?: string }> = hidden.map((g) => ({
    label: '👁  Restore: ' + g,
    badge: 'UNHIDE'
  }));
  opts.push({ label: '↺  Unhide ALL (' + hidden.length + ' groups)' });

  showMenu('👁', 'Manage Hidden Groups', opts).then((idx) => {
    if (idx === null) return;
    if (idx === hidden.length) {
      for (var i = 0; i < hidden.length; i++) host.storage.setGroupHidden(hidden[i], false);
      showToast('Restored all hidden groups');
    } else if (hidden[idx]) {
      host.storage.setGroupHidden(hidden[idx], false);
      showToast('Restored ' + hidden[idx]);
    }
    onDone();
  });
}

function openParentalSettingsMenu(host: ManageHost, onDone: () => void): void {
  var s = host.storage.getSettings();
  showMenu('🔒', 'Parental Controls', [
    {
      label: s.parental_enabled ? '✓  Parental PIN Enabled (Tap to Disable)' : 'Enable 4-Digit Parental PIN',
      checked: s.parental_enabled
    },
    { label: '🔑  Set / Change 4-Digit PIN' },
    { label: '🚪  Lock App on Startup: ' + (s.parental_lock_startup ? 'ON' : 'OFF'), checked: s.parental_lock_startup },
    { label: '⚙  Lock Settings Menu: ' + (s.parental_lock_settings ? 'ON' : 'OFF'), checked: s.parental_lock_settings }
  ]).then((idx) => {
    if (idx === null) return;
    if (idx === 0) {
      if (!s.parental_enabled && !s.parental_pin) {
        showPinKeypad('Create 4-Digit PIN', 'Choose a 4-digit PIN to protect app sections.').then((pin) => {
          if (pin) {
            host.storage.updateSettings({ parental_enabled: true, parental_pin: pin });
            showToast('Parental PIN enabled');
          }
          onDone();
        });
      } else {
        host.storage.updateSettings({ parental_enabled: !s.parental_enabled });
        onDone();
      }
    } else if (idx === 1) {
      showPinKeypad('Set New 4-Digit PIN', 'Enter new 4-digit PIN.').then((pin) => {
        if (pin) {
          host.storage.updateSettings({ parental_pin: pin, parental_enabled: true });
          showToast('PIN updated');
        }
        onDone();
      });
    } else if (idx === 2) {
      host.storage.updateSettings({ parental_lock_startup: !s.parental_lock_startup });
      onDone();
    } else if (idx === 3) {
      host.storage.updateSettings({ parental_lock_settings: !s.parental_lock_settings });
      onDone();
    }
  });
}
