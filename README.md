# Canadian IPTV (Samsung Tizen TV)

Native Samsung Smart TV web application port of [DeadManBP/Canadian-IPTV](https://github.com/DeadManBP/Canadian-IPTV), tailored for **Samsung Tizen 5.0+** TVs (verified target: **UN50TU7000FXZC / Tizen 5.5 / Chromium 69**) with hardware **AVPlay** decoding and full Smart Remote D-pad navigation.

---

## Features

- **Hardware-Accelerated Video Playback (`webapis.avplay`)**: 4K adaptive playback, MPEG-TS (`.ts`) & HLS (`.m3u8`), VOD MP4/MKV, embedded audio & subtitle track switching, speed control (`0.5x`–`2x`), `-15s`/`+15s` seek, Sleep Timer, Inactivity Auto-Stop, Stream Stats HUD (`INFO`), and stall-recovery reconnect watchdog.
- **TV Guide (3-Column Workspace)**: Categories pane, live Now & Next EPG banner, searchable channel list, `/timeshift/` catch-up playback, alternate stream version switching, category hiding, and alphabetical sorting.
- **Free TV**: Built-in public Canadian (`Free-TV/IPTV`, `iptv-org`), US, UK, AU, and English genre channels with live stream health checks (`● LIVE` / `✕ OFFLINE`) and Hide Inactive filter.
- **Movies & TV Shows (Xtream VOD)**: All 7 sort modes (`Latest Releases`, `Recently Added`, `Most Popular`, `Top Rated`, `A–Z`, `Z–A`, `Provider Order`), Seasons & Episodes browser, watched badges, and resume prompts.
- **Android Backup Compatibility**: Direct `canadian-iptv-backup.json` export and import via Wi-Fi URL, pasted JSON (using your phone keyboard in Apps2Samsung), or `.json` file.
- **Family-Friendly Safeguards**: Customizable overscan margin, Hide Adult Groups, Strip Prefixes, and optional 4-digit Parental PIN lock.

---

## Installing on Your Samsung TV (Using Only Your Samsung S25 FE)

You do **not** need a Windows PC or Tizen Studio. **Apps2Samsung** on your Android phone automatically generates a signing certificate for your TV and sideloads the `.wgt` release directly over Wi-Fi.

### Step 1: Turn on Developer Mode on the TV (One-Time Setup)
1. Turn on your Samsung TV and make sure it is on the **same Wi-Fi/network** as your Samsung S25 FE.
2. Open the **Apps** screen from the Samsung Smart Hub home bar.
3. Using the TV remote (or virtual number pad via the **123** button), enter **`1 2 3 4 5`**.
4. In the Developer Mode popup, toggle **Developer Mode** to **ON**.
5. Enter your **S25 FE's local Wi-Fi IP address** as the **Host PC IP** (e.g., `192.168.x.x` from Phone *Settings -> Wi-Fi -> Current Network*).
6. Press **OK**, then **power-cycle the TV completely** (hold Power button for ~3 seconds until the Samsung logo reappears, or unplug for 10 seconds).

### Step 2: Install Using Apps2Samsung on Your S25 FE
1. Install **Apps2Samsung** for Android from [Apps2Samsung Releases](https://github.com/Apps2Samsung/Apps2Samsung/releases).
2. Open Apps2Samsung -> select your discovered Samsung TV.
3. On first install, sign in once with a free **Samsung Account** (matching or added for certificate creation) when prompted — Apps2Samsung creates and saves your TV's DUID signing certificate automatically.
4. Go to **Add Source** -> paste `https://github.com/DeadManBP/Canadian-IPTV-Tizen` (or download `Canadian-IPTV-tizen.wgt` from the latest GitHub Release and choose **Install Custom `.wgt`**).
5. Tap **Install**. **Canadian IPTV** will appear on your TV's **Apps** row — pin it to the **Home Bar** so your wife can open it with a single click!

> **Steam Deck Option**: You can also download the `.deb` or `AppImage` build of **Apps2Samsung** in Desktop Mode on your Steam Deck and point the TV's Host PC IP at your Steam Deck.

---

## Will It Stay Installed After Rebooting the TV?

**Yes.** Sideloaded apps stay installed and keep all your logins/favourites across normal TV reboots and power off/on cycles. To keep it installed permanently:
1. Keep **Developer Mode** set to **ON** on the TV.
2. Turn **Auto Update** **OFF** in Samsung TV **Settings -> Support -> Software Update** (firmware updates can occasionally clear developer-signed apps).
3. To update to a newer version later, simply tap **Update** inside Apps2Samsung (keep using the same Samsung certificate so your TV settings and playlists stay intact).

---

## Moving Your Existing Playlists from Android IPTV

1. In your Android/Android TV **Canadian IPTV** app, go to **Settings / Sources -> Backup & Restore -> Export** (`canadian-iptv-backup.json`).
2. Load it onto Tizen TV using either:
   - **Import Backup URL** in **Sources** (for example, host the file for 30 seconds from your Steam Deck with `python3 -m http.server 8000` -> enter `http://<steam-deck-ip>:8000/canadian-iptv-backup.json`), OR
   - **Paste Backup JSON** in **Sources** using Apps2Samsung's built-in **Remote Phone Keyboard** from your S25 FE.

---

## Remote Controls (Samsung Smart Remote)

| Button | Action |
|---|---|
| **D-Pad** | Move between Navigation Rail, Categories, Channels & Player HUD |
| **OK (Short Press)** | Select / Play Channel / Toggle Play-Pause HUD |
| **Hold OK (Long Press)** | Open Channel Options (Add to My List, Other Versions, EPG & Catch-up) |
| **Right Arrow** (on channel row) | Quick open Channel Options |
| **Back** | Close Modal -> Hide Player Overlay -> Exit Player -> Return Home |
| **Ch + / Ch -** | Next / Previous channel while watching |
| **Play/Pause / Rewind / FF** | Direct transport controls |
| **Info** | Toggle real-time Stream Stats HUD |

---

## Building Locally

```bash
npm install
npm run typecheck
npm run build:wgt
npm run verify:m69
```
