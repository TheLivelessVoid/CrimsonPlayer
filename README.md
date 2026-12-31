<div align="center">

![CrimsonPlayer banner](docs/banner.png)

# CrimsonPlayer

**A music player for your own music library — on your PC and in your browser.**

![Electron](https://img.shields.io/badge/Electron-45-1f1f1f?logo=electron&logoColor=white)
![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white)
![Web](https://img.shields.io/badge/Web-PWA-c81e2a?logo=pwa&logoColor=white)
![Cloud](https://img.shields.io/badge/Cloud%20Sync-Supabase-3ECF8E?logo=supabase&logoColor=white)

[Highlights](#highlights) · [Screenshots](#screenshots) · [Getting started](#getting-started)

</div>

---

CrimsonPlayer is a music player for your own music library.
It has two parts that work as one:

- **CrimsonPlayer Desktop** — an Electron app for Windows. It plays local audio files, edits their metadata, and syncs your library to the cloud.
- **CrimsonPlayer Web** — a mobile-friendly web app (PWA). It streams your library from the PC on your local network, or over the internet through a Cloudflare Tunnel, or from cloud storage. It can also play on the device itself.

Your library, playlists, favorites, settings, session and beat sync calibration stay in sync between the desktop app and the web app through your Supabase account.

---

## Table of contents

- [Highlights](#highlights)
- [Screenshots](#screenshots)
- [Library](#library)
- [Playback](#playback)
- [Sound and effects](#sound-and-effects)
- [Lyrics](#lyrics)
- [Crimson Canvas (looping visual)](#crimson-canvas-looping-visual)
- [Beat-reactive visuals and beat sync](#beat-reactive-visuals-and-beat-sync)
- [Remixes](#remixes)
- [Playlists, folders and smart playlists](#playlists-folders-and-smart-playlists)
- [Statistics and Crimson Wrapped](#statistics-and-crimson-wrapped)
- [Vibe Radar, Radio and Discover](#vibe-radar-radio-and-discover)
- [Full-screen views and themes](#full-screen-views-and-themes)
- [Cloud sync and CrimsonPlayer Web](#cloud-sync-and-crimsonplayer-web)
- [Desktop system integration](#desktop-system-integration)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Project structure](#project-structure)
- [Getting started](#getting-started)

---

## Highlights

- Local music library with fast search, covers, lyrics and full metadata editing.
- Two audio engines with crossfade, gapless playback and BPM-matched Auto-DJ.
- 6-band equalizer, sound profiles, bass boost, compressor, echo, reverb and 8D spatial audio.
- Beat-reactive cover glow, cover bop, waveform pulse and edge light.
- Beat sync calibration you can lock by hand. It is saved with the track and never drifts or gets overwritten by sync.
- Crimson Canvas: a looping GIF or video behind the Now Playing cover, with loop, rebound and speed controls.
- Time-synced lyrics with per-track timing offset and a full-screen lyrics view.
- Virtual remixes (Slowed / Sped Up / custom copies) and remix families that share lyrics, Canvas and beat sync.
- Smart playlists, playlist folders, tags, artist profiles with pictures and bios.
- Crimson Wrapped story and PNG recap card, listening statistics, Vibe Radar, internet Radio and Discover (YouTube Music streaming and download).
- Cloud sync between desktop and a mobile-friendly web app.
- Library backups, export/import, undo history and a library health check.

---

## Screenshots

> Replace the placeholder text below with your own images. Save each PNG in `docs/screenshots/` with the file name shown, then replace the placeholder with the image link in the comment under the table.

| | |
| :---: | :---: |
| **Now Playing**<br>*add `docs/screenshots/now-playing.png`* | **Full-screen Lyrics**<br>*add `docs/screenshots/lyrics.png`* |
| **Beat Sync Calibration**<br>*add `docs/screenshots/beat-sync.png`* | **Crimson Canvas**<br>*add `docs/screenshots/canvas.png`* |
| **Statistics and Crimson Wrapped**<br>*add `docs/screenshots/stats.png`* | **CrimsonPlayer Web**<br>*add `docs/screenshots/web-mobile.png`* |

<!--
When the files are in place, replace the placeholder table with this one:

| | |
| :---: | :---: |
| ![Now Playing](docs/screenshots/now-playing.png) | ![Full-screen Lyrics](docs/screenshots/lyrics.png) |
| ![Beat Sync Calibration](docs/screenshots/beat-sync.png) | ![Crimson Canvas](docs/screenshots/canvas.png) |
| ![Statistics and Crimson Wrapped](docs/screenshots/stats.png) | ![CrimsonPlayer Web](docs/screenshots/web-mobile.png) |

To add more spots, copy a row and change the image file name and alt text.
-->

---

## Library

- **Import** audio files or scan whole folders. Scanned folders can be checked again for new files.
- **Watch folder**: new audio files added to the folder are imported automatically.
- **Auto-rescan**: checks scanned folders for new music when the app starts and every minute.
- **Views**: Home shelves, All Songs, Artists, Albums, Playlists, Liked Songs, Recently Played, Most Played, Statistics, Search, Discover and Radio.
- **Search**: top search with history, library search in the sidebar, and a song search inside the "Add to playlist" dialog.
- **Track editing**: title, artist, album, genre, year, mood/genre tags and cover art (upload, search and fetch from the web, or auto-fill).
- **Write tags to file**: optional. You can keep edits in the app only, or write them into the audio file.
- **Tags**: up to 8 short tags per song, shown as colored pills and quick filter chips at the top of lists.
- **Artist profiles**: picture, "About" bio, top songs and discography. Profiles can be edited and auto-filled.
- **Auto-fill missing details**: fills only blank fields for one track, one artist or the whole library (album, genre, year, cover, lyrics, artist picture and bio). Existing values stay untouched.
- **Library health**: check that every file exists, relink a moved folder, remove missing entries, find and remove duplicates.
- **Backups**: rolling copies before tracks or playlists are removed, plus an hourly backup. The last 12 are kept and can be restored from Settings. The restore list shows the song count, playlist count and play count of each backup. If the library file is broken, the newest valid backup opens automatically. If the library opens empty and a backup has songs or playlists, the app shows a Restore button. An empty app state never overwrites the library file, and an empty cloud copy never removes local songs, playlists or scan folders. Cover files and Canvas files used by a backup are kept so a restore still shows artwork. If artwork files are missing after a restore, **Settings → Library health → Repair artwork** downloads them from the cloud media bucket again, or extracts the song cover from the audio file.
- **Export / import**: save the whole library to JSON, merge a JSON export, or import M3U and XSPF playlists.
- **Undo**: `Ctrl+Z` restores the last change in this session (playlists, tracks, metadata, beat calibration). Settings shows an undo history.
- **Sidebar**: collapse and expand, drag to resize, pin/unpin/reorder built-in items, and choose a view mode (compact or default, list or grid).
- **Custom tracklist columns**: choose which columns show in list views and their order.
- **Duplicate detection**: a song counts as a duplicate when the path, the file hash, or the metadata and file size match.

---

## Playback

- Play, pause, previous, next, seek and volume, with a waveform seek bar that shows real peaks.
- **Shuffle** and **Smart Shuffle** (mixes artists, avoids repeats in a row, favors songs you play less) and **Repeat** (off / all / one).
- **Crossfade** between tracks with an adjustable duration (0.5 s to 12 s).
- **BPM-matched crossfade (Auto-DJ)**: when both songs have a known BPM, the outgoing song is tempo-matched to the incoming one during the fade, then eased back to normal speed.
- **Gapless playback**: loads the next file early and starts it the moment the current song ends.
- **Playback speed and pitch**: 0.50x to 2.00x, with "Preserve pitch" on or off. The speed control also shows quick sound profiles and 8D audio.
- **A-B loop**: set marker A and marker B on the track, drag the markers, and loop that section.
- **Queue**: view upcoming songs in the Now Playing panel, drag to reorder, remove one, click to jump, or clear the queue. You can also add a song to play next or at the end of the queue.
- **Session restore**: the last song, position, queue, speed and playing state are saved and restored on the next launch.
- **Media keys**: Play/Pause, Next and Previous work in the background, from the keyboard, the system tray and the Windows taskbar thumb buttons.
- **Sleep timer** (web app): pause playback after a set number of minutes.
- **Device or PC playback** (web app): stream on your phone or tablet, or control playback on the PC.

---

## Sound and effects

- **6-band equalizer** with a curve graph, presets, manual mode and your own saved presets.
- **Sound profiles**: save the equalizer and all effects as a named profile. A playlist can have a default sound profile and a default playback speed that turn on when you play from that playlist.
- **Effects**: bass boost, compressor, echo (delay, feedback, mix) and reverb mix.
- **8D spatial audio**: pans the sound smoothly left and right like an orbit. Orbit speed is adjustable.
- **ReplayGain / loudness normalization**: uses ReplayGain tags when the file has them. Other songs are measured and evened out. Radio streams and downloads are leveled too.

---

## Lyrics

- Paste plain lyrics or time-synced LRC lines, or load an `.lrc` file.
- **Fetch lyrics** from the web for a track or in bulk.
- **Per-track lyric timing**: nudge lyrics by 0.25 s earlier or later in the Lyrics editor or full-screen lyrics. Each track keeps its own offset. Click the offset value to reset it to 0.00 s. Press the "Sync to current line" button to set the exact start of a line from the current playback time.
- **Lyrics preview** in the Now Playing panel.
- **Full-screen lyrics** with big highlighted lines, tinted background, a live clock HUD and playback controls.
- Lyric timing and lyrics are shared inside a remix family.

---

## Crimson Canvas (looping visual)

- Add an MP4, WebM or GIF to a track as its **Crimson Canvas**. The cover changes into the Canvas when playback starts.
- **Loop modes**: Continuous Loop, or Rebound (Boomerang).
- **Playback speed**: 0.25x to 3x, with **Auto-Match Song Speed** so a slowed or sped-up remix plays the Canvas at the same speed.
- **Sync offset**: in **Calibrate Beat Sync**, nudge the Canvas video by ±1, ±10 or ±100 ms (up to ±5000 ms) so its motion lands on the beat, or shift the loop for another reason. Positive values show the video later.
- **Shape**: switch between a rectangle and a square in the Now Playing panel.
- **Show Canvas for all tracks** switch in the Now Playing panel (next to a **Cover Bop** on/off switch), and a per-track Canvas in fullscreen.
- **Apply to Remix Family**: share one Canvas with the Slowed / Sped Up versions of the same song.
- Covers, Canvas files, playlist covers and artist pictures are stored locally and uploaded to the cloud media bucket for the web app.

---

## Beat-reactive visuals and beat sync

- **Beat-reactive cover glow**: a soft glow around the cover that swells with the bass and the beat.
- **Beat-reactive cover bop**: a subtle bounce of the cover on the beat, with a quick on/off switch in the Now Playing panel and adjustable intensity (0% to 100%).
- **Waveform pulse** and **edge light**: the seek waveform and a rim of light around the window pulse with the beat.
- **Full-screen aurora**: a soft background that moves with the bass.
- **Beat sync calibration** (from a track menu or right-click on the Now Playing cover):
  - Auto-detect BPM and first beat from the audio.
  - Set BPM by number, slider, ½x / 2x buttons, or **Tap Beat**.
  - **Sync Beat Now (Spacebar)** locks the beat grid to the exact playback moment.
  - Fine-tune the offset by ±1, ±10 or ±100 ms.
  - "Reset to Auto" removes the manual calibration.
  - Calibration is shared with the remix family of the song.
  - **Canvas video sync offset**: the same dialog can move the Crimson Canvas video ±1, ±10 or ±100 ms at a time (up to ±5000 ms), with a Reset button. It tunes the Canvas to the beat while the song plays. The offset is shared with remix versions that use the same Canvas. When Crimson Canvas is on, the example image at the top of the dialog shows the Canvas video instead of the cover art, and it moves as you nudge the offset.
- **Stable timing**: the beat grid reads the audio clock on every frame, so it never drifts when frames are slow or dropped. The Canvas video is locked to the audio clock at every start, seek and loop.
- Smooth cover transition when skipping tracks (can be turned off; respects Reduced Motion).

---

## Song editor

Open **Song Editor** from any song menu (including right-click on the Now Playing cover). It edits the song in place, without changing the audio file.

- **Waveform timeline**: shows the song waveform, the kept range and a live playhead. Click the waveform to jump. Drag the handles to move the trim points and the Cover Bop fades.
- **Preview**: **Play** and **Restart** audition the song with the current edits applied live. **Loop preview** keeps the preview inside the trimmed range while the dialog is open.
- **Trim start and end**: play only the part of the song you keep. Set each point to the playhead, nudge by ±0.1 s or ±1 s, or drag the Start and End handles. Playback starts at the trim start and moves to the next song at the trim end (Repeat One repeats the trimmed part).
- **Auto-Trim Silence**: finds silent space at the start and the end and trims it. The status line shows how much was cut.
- **Audio fades**: fade the volume in after the trim start and out before the trim end (0 to 30 seconds). Fades follow the song speed.
- **Cover Bop fades**: set where the cover bounce fades in and where it fades out, plus the fade length (0.2 to 10 seconds). **Auto-Detect Bop Fades** finds where the beat starts and stops and sets the fades there.
- **Apply to remix versions**: share the edits with Slowed / Sped Up versions of the same audio file (new remixes copy the edits too).
- Edits apply as you make them, and **Save** keeps them. **Cancel** discards them. Song edits sync to the cloud and have a save time, so a pull keeps the newer value.

---

## Remixes

- **Virtual remixes**: from the Create Remix menu on any song, make a Slowed (0.85x), Sped Up (1.15x), Super Slowed (0.75x) or Super Sped Up (1.30x) version without changing the original.
- **Create All 4 Versions**: make Sped Up, Super Sped Up, Slowed and Super Slowed copies at once, in that order. They join the remix group of the original song.
- **Sort Remixes**: right-click the main song of a remix group and choose **Sort Remixes** (below Create Remix). The remixes in the group go in this order: Sped Up, Super Sped Up, Slowed, Super Slowed. Other remixes, such as custom ones, go after them.
- **Create Custom Remix**: make a remix copy with custom speed (0.5x to 2x), reverb, pitch (-12 to +12 semitones, "Pitch changes with speed"), bass boost and track volume, plus custom artwork.
- **Remix families**: a song and its remix versions share lyrics, Crimson Canvas, beat sync and song editor settings. Play counts can be merged into one total, and remixes can be grouped under the original song in lists.
- **Group songs by drag**: turn on **Group remixes** (the button in the list toolbar). Then drag a song onto another song, or onto the main song with the "N remixes" label. The dragged song joins that remix group. If the target song has no remixes yet, this makes a new group. In a playlist, drop on the song title or the remixes label to group, or drop on the rest of the row to reorder. Undo removes a wrong drop. Drag grouping works in the desktop app; the web app shows the same groups after sync.

---

## Playlists, folders and smart playlists

- Create, edit, delete, pin and reorder playlists. Each playlist has a name, description, cover image, color and optional folder.
- **Folders** group playlists in the sidebar.
- **Add songs** dialog with search, multi-select and "Import files…" inside the dialog.
- **Add to playlist** picker that can also search Discover and add songs from there.
- **Drag to a playlist**: drag songs onto a playlist in the Your Library sidebar (or a cover in the playlist strip) to add a copy. The source playlist keeps its songs. With **Group remixes** on, dragging a main song with folded remixes copies the whole group. Inside a playlist, dragging a main song moves its folded remixes with it.
- **Smart playlists**: save filter rules — artist contains, minimum/maximum plays, added after/before, minimum/maximum length, and "not a remix". A live preview shows how many songs match. The playlist updates itself as your library and play counts change.
- Import and export playlists as M3U / XSPF files.

---

## Statistics and Crimson Wrapped

- **Listening Statistics**: total listening time, most-played songs and artists, favorite genres, monthly recap, plays by hour, and per-song listening time.
- **Crimson Wrapped**: a full-screen story of your listening — minutes listened, top artists, top songs, your top hour and a listener persona.
- **Save Recap Card as PNG**: save a shareable image card of your Wrapped summary.
- The web app can export a Wrapped card too.

---

## Vibe Radar, Radio and Discover

- **Vibe Radar**: pick a mood on a 2D pad or with Energy (Chill → Hype) and Tempo (Slow → Fast) sliders. It mixes detected BPM, playback speed and loudness to build a session queue from your library. It shows a preview and the matched songs before you start.
- **Vibe mixes** (web app): quick mood mixes built from the same idea.
- **Radio**: save your own internet radio stations (name and stream URL) and play them. Radio supports loudness leveling and media keys.
- **Discover**: search and browse YouTube Music.
  - Stream songs directly, or add them to the play queue.
  - Add albums and playlists to the download queue. Downloaded songs are saved as `.m4a`, with progress shown per item, cancel and retry.
  - Use **Reveal in Explorer** to open the saved file.
  - Downloaded songs can be added to your library and playlists, with loudness normalization.
  - Recent streams are cached and the next track is preloaded.
  - Discover streams are saved to your library when you like them.

---

## Full-screen views and themes

- **Full-screen Now Playing** with three modes: Canvas, Lyrics and Cover. Switch with the mode buttons or zoom/scroll controls.
- **Themes**: Crimson Dark, OLED Pure Black, Chameleon Adaptive (adapts to cover art) and Midnight Slate.
- **Accent color**: pick from presets or a custom color, or reset to the theme default.
- **Layout options**: sidebar width, artwork size, tracklist density, playlist title size, player bar style (default, compact, large artwork, minimal), cover double-click action (Liked, full-screen lyrics, or slowed toggle) and app zoom (10% to 200%).
- **Mini player**: shrink the window to a small always-on-top player. Drag any edge or corner to resize it. Show or hide the media panel in the middle. The mini player remembers its window size and media panel state when you reopen it or restart the app. Use the exit button in the title bar to return to the normal window. Click the image to switch between cover art and Crimson Canvas. Cover Bop and Glow still work in the mini player.
- **Shared-element view transitions**: smooth animations when moving between views (respects Reduced Motion).
- Startup splash screen, collapsible Now Playing panel, and resizable side panels.

---

## Cloud sync and CrimsonPlayer Web

- **Account**: create an account or sign in with email and password (Supabase).
- **Library sync**: tracks, playlists, folders, favorites, recent plays, radio stations, settings, artist profiles, session and **beat sync** are pushed to and pulled from the cloud.
  - Manual beat sync, the Canvas sync offset and song editor settings have a save time. A pull keeps the newer value, and keeps a local one if the cloud copy has none. They never get silently lost.
  - A "Synced from cloud" toast and the account menu show the last sync time. "Sync Now" runs a manual sync.
- **Media sync**: songs, covers, Canvas files, playlist covers and artist pictures upload to a cloud media bucket, and removed files are deleted from it. New songs added on the PC upload their audio on the next cloud sync ("Sync Now"), so they play in the web app without a separate script.
- **CrimsonPlayer Web** (Settings → Account & Mobile → "Enable CrimsonPlayer Web (Anywhere Access)"):
  - Serves the web app on your local network (LAN URL) and starts a Cloudflare Tunnel so it works over 4G/5G from anywhere.
  - Shows the public URL, a Copy URL button, the LAN URL and a QR code to open it on a phone.
- **Web app features**:
  - Installable PWA with a service worker cache, standalone display and app icons.
  - Responsive layout with a mobile bottom navigation bar (Home, Search, Library, Account) and mobile mini-player.
  - Stream from your PC, stream from cloud storage, or control the PC.
  - Now Playing / synced lyrics / queue full-screen overlay, speed presets (0.85x, 1.0x, 1.15x), sleep timer, Vibe mixes, Crimson Wrapped, radio, Discover, beat bop and edge glow.
  - **Offline songs**: right-click a song (or long-press on Android) and choose **Download for offline**, or open Settings → Offline and click **Download all songs**. Saved songs play with no internet. Remove one song from its menu, or remove all in Settings.
  - Smart preloading, partial song caching for fast first play, and cloud media links with refreshed tokens.

---

## Desktop system integration

- Frameless window with custom title bar, minimize, maximize and close buttons.
- System tray icon with playback controls, track tooltip and click-to-show.
- Windows taskbar thumbnail buttons and taskbar progress.
- Desktop notifications with the track title, artist and artwork.
- Global media key shortcuts.
- App menu (File, Edit, View, Window) on `Alt`.
- Error log (Settings → Sidebar items → Open error log).
- Reveal files in Explorer, write tags to files, and prepare Canvas rebound videos.

---

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Space` | Play or pause (also Sync Beat Now inside the Calibrate Beat Sync dialog) |
| `←` / `→` | Seek back / forward 5 seconds |
| `Shift` + `←` / `→` | Previous / next track |
| `S` | Toggle shuffle |
| `R` | Cycle repeat mode |
| `M` | Mute or unmute |
| `F` | Save or remove the current track from Liked Songs |
| `Ctrl` + `F` | Focus the search box |
| `Ctrl` + `Z` | Undo the last change |
| `Ctrl` + `A` | Select all songs in view |
| `Delete` | Remove selected songs |
| `Ctrl` + `+` / `-` / `0` | Zoom in / out / reset zoom |
| `Alt` | Open the app menu |
| `F11` | Toggle fullscreen |
| `↑` / `↓` | Move focus between tracklist rows |
| `Enter` | Play the focused row or card |
| `?` | Open Keyboard shortcuts and What's New |
| `Esc` | Close menus, modals and fullscreen |
| Media Play/Pause, Next, Prev | Control playback when the app is in the background |

The shortcut list is searchable in the app. Open it from the `?` button or from Settings.

---

## Project structure

```
main.js            Electron main process: windows, IPC, library storage, tags, metadata,
                   Discover (ytmusic-api, yt-dlp, ffmpeg), tray, media keys, web server and tunnel
preload.js         Safe bridge between the renderer and main (window.api)
index.html         Desktop app shell
desktop.css        Desktop styles and animations
renderer-core.js   Desktop renderer part 1: state, library, views, sidebar, search, settings,
                   Wrapped, Discover, cloud sync
renderer-player.js Desktop renderer part 2: Now Playing panel, player, queue, Canvas, lyrics,
                   beat sync and beat FX, modals, events, init
web/
  web.html         Web app shell
  styles.css       Web and mobile styles
  app.js           Web app logic: library cache, cloud sync, streaming, player, Wrapped, Discover
  sw.js            Service worker (offline shell and song cache)
  manifest.json    PWA manifest
  icon-*.png       App icons
scripts/
  check.js         Syntax check for the main JS files (npm run check)
bin/               cloudflared binary for the tunnel
```

The desktop renderer is split into two classic scripts that share one global scope. Load order in `index.html` is `renderer-core.js`, then `renderer-player.js`.

---

## Getting started

**Requirements:** Node.js, npm, and Windows (for the packaged build). The desktop app uses Electron 45.

```bash
npm install        # install dependencies
npm start          # run the desktop app
npm run check      # syntax check of the main JS files
npm run build      # build the Windows app with electron-builder
```

**Main libraries used:** Electron, electron-builder, music-metadata, node-taglib-sharp, ffmpeg-static, yt-dlp-wrap, ytmusic-api.

**Storage:**

- The library is saved as JSON by the Electron main process, with automatic backups in the app data folder. Only one app copy runs at a time, so two windows cannot write the library at the same time.
- The desktop app can serve the web app on your LAN and tunnel it with `cloudflared`.
- Cloud sync uses a Supabase `user_library` table and a private `media` storage bucket.

**Web deployment:** the web folder can be hosted on GitHub Pages (`*.github.io`). In cloud mode the web app loads songs, covers, Canvas files and artist pictures from the Supabase media bucket. When opened from the PC server, it streams from the PC instead.
