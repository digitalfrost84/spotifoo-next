# SpotiFoo Next

An album-first theme for **foobar2000 v2**, powered by **[foo_ui_webview2](https://github.com/NereaFantasia/foo_ui_webview2)** and inspired by Br3tt's **[Spotifoo](https://www.deviantart.com/br3tt/art/Spotifoo-1.3.1-190517269)**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-light.png">
  <img alt="SpotiFoo Next — Rams Light and Miami Dark themes with Inter font" src="docs/screenshots/hero-light.png">
</picture>

*Adapts to GitHub's Light (**Rams Light** theme) and Dark (**Miami Dark** theme) mode, using the **Inter** font. Full size: [Rams Light](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/hero-light.png) · [Miami Dark](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/hero-dark.png).*

## Highlights

Built for large album collections in foobar2000, SpotiFoo Next stays fast at 50,000+ tracks and adapts its colors to the playing cover. It scales cleanly from a laptop to a living-room TV, pairs your playlist with synced lyrics, follows standard Windows shortcuts, and keeps multiple pressings of the same album distinct.

### Speed

SpotiFoo Next handles libraries with dozens of playlists and 50,000+ tracks. It opens fast, scrolls smoothly, filters as you type, and lands right on the track you picked when you clear the search. Click any column header to sort your view without changing your playlist.

### Adaptive Cover Themes

By default, SpotiFoo Next adapts its Light and Dark colors to the playing album cover, blending between albums and settling on Neutral when stopped. You can let bright and dark covers switch Light and Dark mode too, or choose from **27 color schemes** (24 with Light & Dark pairs that follow Windows automatically) and **9 built-in font pairings**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/settings-themes-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/settings-themes-light.png">
  <img alt="SpotiFoo Next — Settings dialog matching the playing album cover in Light and Dark mode with IBM Plex Sans font" src="docs/screenshots/settings-themes-light.png">
</picture>

*Settings dialog adapting to the playing album cover in Light and Dark mode (**IBM Plex Sans** font), alongside 27 color schemes and 9 font pairings. Full size: [Light](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/settings-themes-light.png) · [Dark](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/settings-themes-dark.png).*

### Readable on Any Screen

Whether you sit at a 13" laptop or across the room from a TV, every detail stays readable. Adjust **UI Zoom (`75%–400%`)** and **Font Scale (`80%–200%`)** independently.

### Synced Lyrics

Follow time-synced lyrics in the Lyrics & Details panel, click any line to seek, and load from embedded tags, `.lrc` files, or optional online lookup. When a live take or alternate intro drifts off beat, right-click any line to align it to the current moment (or `Alt+Click`). Each track remembers its own offset.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/lyrics-and-search-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/lyrics-and-search-light.png">
  <img alt="SpotiFoo Next — Synced lyrics and filtered playlist in Rosé Pine Light and Tokyo Night Dark themes with Geist font" src="docs/screenshots/lyrics-and-search-light.png">
</picture>

*Lyrics & Details panel alongside a `genre:rock` filter in **Rosé Pine Light** and **Tokyo Night Dark** themes (**Geist** font). Full size: [Rosé Pine Light](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/lyrics-and-search-light.png) · [Tokyo Night Dark](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/lyrics-and-search-dark.png).*

### Familiarity

The interface follows standard Windows conventions, so the shortcuts you already know carry straight over. `Ctrl+F` searches, `F2` renames, `Esc` cancels step by step, `Ctrl+Z` undoes, `F4` opens the playback-order picker, and mouse Back/Forward steps through your history. Right-click any track or album header for native foobar2000 actions ([visual guide & tips](docs/GUIDE.md) · [all shortcuts](docs/SHORTCUTS.md)).

### Pressings & Remasters

Keep more than one version of the same album? SpotiFoo Next reads MusicBrainz, Discogs, and ReplayGain tags so every pressing, format, and Dynamic Range rating stands out in your playlist.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/multiple-releases-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/multiple-releases-light.png">
  <img alt="SpotiFoo Next — Five pressings of the same album in Gruvbox Light and Phthalo Dark themes with Atkinson Hyperlegible font" src="docs/screenshots/multiple-releases-light.png">
</picture>

*Five editions of the same album in **Gruvbox Light** and **Phthalo Dark** themes (**Atkinson Hyperlegible** font), with medium, Hi-Res, label, year, and Dynamic Range in the header. Full size: [Gruvbox Light](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/multiple-releases-light.png) · [Phthalo Dark](https://github.com/digitalfrost84/spotifoo-next/raw/main/docs/screenshots/multiple-releases-dark.png).*

### Languages

Switch between English, German, Spanish, Russian, and Simplified Chinese ([add a language](src/locales/README.md)).

## Install

Install the required foobar2000 components first, then drop the theme package onto the welcome screen.

### Requirements

| Component | Status | Notes |
| --- | --- | --- |
| **[foobar2000 v2](https://www.foobar2000.org/)** | **Required** | 64-bit recommended (32-bit also works; v1.x is not supported). |
| **[foo_ui_webview2](https://github.com/NereaFantasia/foo_ui_webview2/releases)** (`v2.4.0+`) | **Required** | WebView2 UI host component. |
| **[Playback Statistics (`foo_playcount`)](https://www.foobar2000.org/components/view/foo_playcount)** | Optional | Populates the **PLAYS** column (not needed for ratings). |
| **[OpenLyrics (`foo_openlyrics`)](https://www.foobar2000.org/components/view/foo_openlyrics)** | Optional | Adds more lyrics sources and saves them to tags or `.lrc` files. |

### Setup & Updating

1. Install **foobar2000 v2** and **foo_ui_webview2** (`v2.4.0+`), choose **Webview2 UI** under **File → Preferences → Display → Default User Interface**, and restart foobar2000 ([install guide](https://nereafantasia.github.io/foo_ui_webview2/how-to/install)).
2. Download **`spotifoo-next.zip`** from the latest [Release](https://github.com/digitalfrost84/spotifoo-next/releases) and drag it onto the `foo_ui_webview2` welcome screen.

**Updating:** Extract `spotifoo-next.zip` into your foobar2000 profile's `webview-ui` folder so `webview-ui\spotifoo-next\index.html` exists, then press **F5**.

## Build from Source

Run the theme in any browser outside foobar2000 with a built-in demo library. Building requires **Node.js 20.19+** (`bash` and `python3` for `check.sh` and packaging):

```bash
npm install
npm run dev                 # http://127.0.0.1:5173
npm test                    # Unit tests
npm run package             # Builds release/spotifoo-next.zip
```

## License

Licensed under the **[MIT License](LICENSE)** (bundled fonts: [SIL OFL 1.1](public/fonts/LICENSES.md)).
