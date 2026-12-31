# SpotiFoo Next — Interface Guide

Every zone in SpotiFoo Next pairs mouse gestures with keyboard shortcuts so you can move through large libraries without digging through menus. For the full key-by-key reference, see [Keyboard Shortcuts](SHORTCUTS.md) or press **`F1`** / **`?`** inside the player.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/ui-map-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="screenshots/ui-map-light.png">
  <img alt="SpotiFoo Next — Annotated workspace map with 11 interactive zones in Tide Light and Catppuccin Dark themes with Public Sans font" src="screenshots/ui-map-light.png">
</picture>

*Annotated workspace map in **Tide Light** and **Catppuccin Dark** themes (**Public Sans** font). Full size: [Tide Light](screenshots/ui-map-light.png) · [Catppuccin Dark](screenshots/ui-map-dark.png).*

## Quick Map

| # | Area | Smartest moves (Mouse + Keyboard) |
| --- | --- | --- |
| **1** | **SpotiFoo menu** | Click **`SpotiFoo ▾`** for the full native foobar2000 menu, or switch back to Default UI / Columns UI anytime. |
| **2** | **Playlist search** | **`Ctrl+F`** / **`/`** — filter with `artist:`, `album:`, `year:1970-1980`, `"quotes"`, and `-exclude`; clear to land on your picked track. |
| **3** | **Library search** | **`Ctrl+L`** / **`Ctrl+Shift+F`** — query your whole foobar2000 media library and press **`Ctrl+Enter`** to save an Autoplaylist. |
| **4** | **Quick scale** | Click **`Aa 100%`** to adjust UI Zoom (`75%–400%`), Font Scale (`80%–200%`), and row density independently (`Ctrl++` / `Ctrl+−` / `Ctrl+0`). |
| **5** | **Playlist sidebar** | Double-click / **`F2`** to rename, middle-click / **`Ctrl+W`** to close, right-click to pin or set default, drop Explorer files onto any playlist, or double-click the divider to reset width. |
| **6** | **Columns & albums** | Click a column header for a non-destructive 3-state view sort (**Asc → Desc → Original**); double-click a column edge to auto-fit; click an album header to select the whole album, right-click it for native foobar2000 album actions, double-click / **`←`** **`→`** to fold. |
| **7** | **Track rows** | Middle-click to queue, type letters to jump, click stars to rate (same star clears), **`Alt+↑`/`↓`** or drag handle to reorder, **`Ctrl+Z`** / **`Ctrl+Y`** to undo/redo. |
| **8** | **Lyrics & Queue** | **`Ctrl+Shift+L`** opens Lyrics — click any synced line to seek, or right-click / **`Alt+Click`** to align shifted timestamps; **`Ctrl+Shift+Q`** opens Queue — click any entry to jump to its source playlist. |
| **9** | **Now Playing jump** | Click the cover or title in the bottom-left corner — or the compact `⌖` button in the playlist header — to jump straight to the playing track, even from another playlist. |
| **10** | **Playback order** | Left-click = next, right-click = previous, **hold and drag** (or **`F4`**) = open the full Repeat / Shuffle picker. Use **Mouse Back / Forward** (`Alt+←` / `Alt+→`) for playback history. |
| **11** | **Seek & Volume** | Scroll on the seekbar for `±5 s` (**`Shift` + scroll**: `±15 s`). Scroll on volume for `±5%`, or hold **`Shift`** while dragging or scrolling for fine `±1%` steps (`M` mutes). |

---

## Top Bar & Search (`1`–`4`)

### Full native foobar2000 menu (`1`)

You are never locked into the theme. Click **`SpotiFoo ▾`** in the top-left corner to open the full native foobar2000 main menu (*File, View, Playback, Library…*), or press **`Ctrl+P`** for foobar2000 Preferences and **`Ctrl+,`** for SpotiFoo Next Settings.

- Double-click empty title-bar space to maximize or restore the window.
- Right-click the title bar (or press **`Alt+Space`**) for the Windows system menu, or press **`F11`** for fullscreen.

### Playlist search & filter operators (`2`)

Press **`Ctrl+F`**, **`Ctrl+K`**, **`F3`**, or **`/`** to filter the active playlist live. Plain words match across title, artist, album, genre, year, and codec, and you can combine operators:

| Syntax | Example | Matches |
| --- | --- | --- |
| `artist:` / `album:` / `title:` | `artist:"porcupine tree"` | Specific field (quotes keep multi-word phrases together) |
| `year:` (or `date:`) | `year:1970-1980` | Exact year or inclusive year range (matches original year too) |
| `genre:` / `codec:` | `genre:rock codec:flac` | Specific genre or audio format |
| `-` prefix | `-live -year:1998` | Excludes matching tracks or fields |

**Smart search memory:** Filtering never wipes your scroll position. If you click or play a match and then clear the search (`Esc` or `×`), SpotiFoo Next lands right on that track inside its full album. If you clear the search without picking anything, it returns you to the exact spot you were browsing before.

### Media library search & Autoplaylists (`3`)

Press **`Ctrl+L`** or **`Ctrl+Shift+F`** (or click the library icon beside the search bar) to search your entire foobar2000 media library using foobar2000 query syntax. Press **`Ctrl+Enter`** inside the dialog to turn the query into a live Autoplaylist, or create a static playlist from the results.

### Quick scale & row density (`4`)

Click **`Aa 100%`** to open the quick-scale menu without leaving your playlist. You can tune **UI Zoom** (`75%–400%`), **Font Scale** (`80%–200%`), and row density (*Compact / Normal / Comfortable*) independently. Keyboard shortcuts **`Ctrl++`**, **`Ctrl+−`**, and **`Ctrl+0`** scale the interface directly without resizing or moving the foobar2000 window.

---

## Playlist Sidebar (`5`)

Toggle the sidebar with **`Ctrl+B`**, filter long playlist lists with **`Ctrl+Shift+P`**, or cycle through playlists with **`Ctrl+Tab`** / **`Ctrl+Shift+Tab`**.

- **Quick actions:** Double-click a playlist (or press **`F2`**) to rename inline. Middle-click a playlist (or press **`Ctrl+W`**) to close it.
- **Right-click menu:** Pin favorites to the top, mark a Default playlist, duplicate, rename, clear, or close.
- **Background drag-and-drop:** Drag audio files or folders from Windows Explorer straight onto any playlist in the sidebar to append them without leaving the playlist you are viewing.
- **Resizable divider:** Drag the divider between the sidebar and the playlist to resize it, or **double-click the divider** to snap back to the default width.
- **Scroll memory:** Every playlist remembers its own scroll position across playlist switches and foobar2000 restarts.

---

## Playlist, Albums & Columns (`6`–`7`)

### Column headers (`6`)

- **Non-destructive 3-state view sort:** Click any column header to cycle **Ascending → Descending → Original order** purely in view memory — your foobar2000 playlist is never modified. To permanently save the current view sort into foobar2000 (undoable with **`Ctrl+Z`**), open the **`…`** toolbar menu or right-click a column header and choose **Save sort order to playlist**.
- **Resize & auto-fit:** Drag any column border to resize *Artist*, *Plays*, *Format*, or *Length*. **Double-click a column border** to auto-fit that column to its visible content.
- **Column header menu:** Right-click the column header row to auto-fit all columns at once or reset all widths to defaults.

### Album headers (`6`)

- **Select an album:** Single-click an album header to select every track in that release.
- **Whole-album native actions:** Right-click an album header to open the native foobar2000 context menu (ReplayGain scanner, Converter, Tagging, Properties) for every track in that release.
- **Collapse or expand:** Double-click an album header (or press **`←`** / **`→`**) to fold or unfold it.
- **Release & ReplayGain badges:** Different pressings or remasters split into separate headers with medium, Hi-Res, label, catalog number, Dynamic Range (`DR`), and ReplayGain (`RG`, with exact gain and peak in its tooltip) badges. Multi-disc albums and vinyl sides stay grouped under one header with inline `Disc N` / `Side A–B` dividers.

### Track rows (`7`)

- **Queue in one click:** **Middle-click** any track to append it to the Playback Queue immediately.
- **Type-ahead jump:** Start typing letters or digits anywhere in the track list to jump straight to a matching track or artist (`M` stays reserved for Mute).
- **Inline star ratings:** Click a star to rate `1–5`; click the same star again to clear the rating. Ratings save to each file's `RATING` tag (no `foo_playcount` needed).
- **Reorder & edit safely:** Move selected tracks with **`Alt+↑` / `Alt+↓`** or the drag handle on the left, copy/cut/paste with **`Ctrl+C` / `Ctrl+X` / `Ctrl+V`**, remove with **`Del`**, and undo or redo any playlist change with **`Ctrl+Z` / `Ctrl+Y`** (`Ctrl+Shift+Z`).
- **Native foobar2000 actions:** Right-click (or **`Shift+F10`**) opens the native foobar2000 context menu; **`Alt+Enter`** opens Track Properties.

---

## Side Panels: Lyrics & Queue (`8`)

Both panels sit on the right side of the workspace and remember their state:

- **Lyrics & Details (`Ctrl+Shift+L`):** Displays cover art, track details, and embedded, `.lrc`, or online lyrics. **Click any synced lyric line** to seek playback straight to that moment. For live versions or alternate intros where timestamps are shifted, **right-click a line** (captures the exact playback timestamp immediately) and choose **Sync here**, or use **`Alt+Click`** (**`Alt+Enter`** on a focused line) for an instant 1-click alignment. A compact sync bar appears only while an offset is active; offsets are remembered per track (and auto-cleared if the lyrics text changes) and can be undone or redone via **`Ctrl+Z`** / **`Ctrl+Y`** (**`Ctrl+Shift+Z`**), the toast **Undo** action, or **Reset** (which is itself undoable). Scrolling the panel manually pauses Auto-scroll for 4 seconds so it never pulls the text out from under you.
- **Playback Queue (`Ctrl+Shift+Q`):** Shows upcoming queued tracks with reorder and clear controls. **Click any queued track** to jump straight to that track inside its source playlist.

---

## Now Playing Bar (`9`–`11`)

### Jump to the playing track (`9`)

Lost in another playlist or scrolled 20,000 tracks away? **Click the cover or title in the bottom-left corner** (a subtle `⌖` indicator appears on hover/focus) or click the compact **`⌖`** button in the playlist header to jump straight back to the currently playing track — switching back to its playlist automatically if needed.

### Playback order & history (`10`)

- **3-in-1 Playback Order button:**
  - **Left-click** cycles to the next playback order.
  - **Right-click** cycles to the previous order.
  - **Hold and drag** (or press **`F4`**) opens the full order picker so you can jump straight to any Repeat or Shuffle mode without cycling — or press **`P`**, **`1`**, **`T`**, **`A`**, **`F`**, **`?`** (`R`), or **`D`** (`0`) while the picker is open.
- **Playback history:** Press **Mouse Back / Forward** (or **`Alt+←` / `Alt+→`**) to step backward and forward through your recently played tracks and jump directly to them.

### Precision Seekbar & Volume (`11`)

- **Seekbar:** Scroll the mouse wheel over the seekbar to step **`±5 s`**, hold **`Shift` + scroll** for **`±15 s`**, or press **`Shift+←` / `Shift+→`** for **`±10 s`**.
- **Volume:** Scroll the mouse wheel over the volume area for **`±5%`**. Hold **`Shift`** while **dragging the slider or scrolling** for fine **`±1%`** precision — handy for dialing in exact levels on high-DPI mice. Press **`M`** or **`Ctrl+M`** to mute.

---

## Themes & Adaptive Album Colors

Open Settings (**`Ctrl+,`**) to adjust how SpotiFoo Next looks:

- **Match playing album cover (on by default):** Colors adjust automatically to the currently playing album cover and blend smoothly when you switch albums. When playback stops or a track has no cover, the interface settles on the calm **Neutral** theme (while keeping high-contrast **Beacon (AAA)** active if you selected it).
- **Light & Dark mode:** By default, SpotiFoo Next follows your **System / Light / Dark** setting across every album. Turn on **Let album cover switch Light / Dark** in Settings if you also want bright covers to switch to Light mode and dark covers to switch to Dark mode.
- **27 static color schemes:** Click any preset card (**Neutral**, **Miami**, **Nord**, **Rams**, high-contrast **Beacon (AAA)**, and more) to switch to a fixed palette immediately. Re-checking **Match playing album cover** turns live cover colors back on without losing your saved preset.

---

## Five Smartest Everyday Workflows

1. **Search, play, and stay in album context:** Press **`Ctrl+F`**, type `artist:"porcupine tree" -live`, press **`Enter`** to play a track, then press **`Esc`**. The filter clears and drops you right onto that track inside its full album.
2. **Step back safely with layered `Esc`:** Pressing **`Esc`** always unwinds exactly one layer at a time — *Active drag → Dialog → Menu / Popup → Search / Filter → Side panel → Track selection* — so one tap never wipes out everything you had open.
3. **Pick the next song without leaving Shuffle:** Enable **Playback follows cursor** in Settings (**`Ctrl+,`**). Even while Shuffle is active, whichever track you highlight plays next, then Shuffle resumes automatically.
4. **Queue while browsing, then jump back:** Middle-click tracks as you browse different albums and playlists. Open the Queue (**`Ctrl+Shift+Q`**) anytime and click a queued entry to hop straight back to its source album.
5. **Feed playlists without losing your place:** Drag a folder of new albums from Windows Explorer directly onto a playlist in the left sidebar — the tracks append there while your current playlist and scroll position stay untouched.

---

Need the complete shortcut table? Open [Keyboard Shortcuts](SHORTCUTS.md) or press **`F1`** / **`?`** inside SpotiFoo Next.
