# taf-doom

Doom in a terminal, as a [TAF](https://github.com/lowtolerance/TAF) application. The simulation runs at 35 tics per second. An 80×25 ANSI terminal can play in 16 colors. The standalone browser can switch between native 320×200 gameplay and colored text, and compatible byte terminals can negotiate Kitty or Sixel.

Pixel mode keeps menus, help, the automap, short messages and pause inside the game image. Press **H** to cycle between a compact HUD with meters and key indicators, a clear view and the automatic status bar. Text terminals retain readable character menus and a one-line HUD. Long or unsupported prompts use that same fallback.

## Play

You need Node.js 22.5 or newer, and git.

```sh
npm install
npm run get-game      # fetches Freedoom, a free game for the Doom engine
npm start             # in this terminal, with sound
npm run web           # in the browser, at http://127.0.0.1:3666, with sound
npm run telnet        # for callers, at telnet 127.0.0.1 2323
```

To play the original, put your own `doom.wad` or `doom2.wad` in `games/`, or name it: `npm start -- /path/to/doom.wad`.

| Option | Effect |
| --- | --- |
| `--blocks half`, `quadrant` or `sextant` | How finely to draw. `quadrant` is the default. `sextant` is sharpest, but needs a font with Unicode 13 block characters |
| `--graphics auto` | Probe for graphics and key releases. Prefer confirmed Kitty, then Sixel with measured cells. Use `kitty` or `sixel` to request just one graphics protocol. Default `text` |
| `--detect` | Negotiate key releases without requesting graphics |
| `--bytes-per-second 64000` | Soft presentation budget per terminal connection |
| `--diagnostics` | Report frame counts, output pressure and input mode after exit |
| `--ansi` | For classic BBS terminals: 16 colors and CP437 blocks. Telnet callers with one get this by themselves |
| `--warp "1 3"`, `--skill 4` | Start on a level |
| `--saves <dir>` | Where saved games go |
| `--no-sound` | Play in silence |
| `--host <address>` | Listen beyond this computer, with `--telnet` or `--web`. Telnet is not encrypted |

## Keys

| Key | Action |
| --- | --- |
| W S or up, down | Walk |
| Left, right | Turn |
| A D | Step aside |
| F or Ctrl | Fire |
| Space or E | Open doors, use switches |
| 1 to 7 | Weapons |
| Tab, Esc | Map, menu |
| R | Keep running, until you press it again |
| G, H, Ctrl+B | Brightness, status bar, block size |
| P | Pause or resume |
| F1, Ctrl+X | Help, leave. On small screens page through help with arrows and close with Esc |

The standalone browser opens a launcher even when the host has no game installed. Use **Browse** to select a trusted local IWAD up to 64 MiB. The file stays in the page. Local saves use the filename, size and last modification time to separate them from the existing host saves. Choose **Use host game** to return to the installed data when available.

Choose classic 4:3, native 8:5 or integer scaling. Integer scaling uses the largest whole multiple that fits, reverting to native fit on smaller displays. The optional CRT effect adds scanlines locally. Change scaling, CRT or the Pixels and Text setting before or during play. In text mode, Detail changes the cell grid. Shift+Tab reaches the toolbar from the canvas. On touch screens, use the pad for motion and menu navigation, tap the picture to confirm, or drag to turn. The browser honors `--warp`, `--skill` and `--no-sound`.

In a browser, don't hold Ctrl to fire while you walk with W. Ctrl+W closes the tab. Use F, or the mouse.

**Holding keys.** Doom needs to know when you let go of a key, and most terminals never say. The browser does, and so do terminals with the [kitty keyboard protocol](https://sw.kovidgoyal.net/kitty/keyboard-protocol/). Anywhere else the app works from key repeat: a tap walks about half a second, and R keeps you moving with both hands free.

## Over a network

Earlier text-renderer measurements on E1M1, walking and turning without a pause, with truecolor quadrants:

| Window | KB a second |
| --- | --- |
| 80x25, 16 colors | 146 |
| 80x25 | 1,000 |
| 120x40 | 2,700 |
| 160x50, sextants | 4,200 |

Standing still costs 1 to 32. After each frame the app asks the terminal to answer. If answers fall behind, it skips frames and then gives up fine color, so a slow line looks rougher but does not lag further and further behind.

Each standalone Telnet caller has a Doom of their own. Four Telnet callers together added about 80 MB to the server. They share one copy of the game file.

## Use it from another TAF app

```js
import { createDoom, folderStorage, loadEngine, loadGame, play } from 'taf-doom'

const doom = createDoom({ module: loadEngine(), ...loadGame(), storage: () => folderStorage(`saves/${callerId}`) })
await play(transport, doom)        // you own the transport
await ui.push(doom, { colors })    // or from inside an app
```

A bulletin board can also run `src/door.js` as a child process that serves all its callers. Its messages are listed at the top of the file. Nightline's DOOM door works this way. A compatible board can explicitly grant RGB565 frames at open. Old boards continue to receive character grids. See [the display contract](W10.9.md#gameplay-and-rendering).

A plain `ui.push(doom)` runs a TAF 1.6 fixed-step view with mapped input, reader descriptions and Studio simulation counters. The standalone hosts and IPC door drive the same simulation directly to accommodate their dedicated keyboard queues, frame receipts and caller clocks. For that path grant what you have: `keyboard` (key releases), `link` (frame pacing), `sound`, `blocks`, `colors: 16`.

`taf-doom/pixels` is a general pixel surface and knows nothing about Doom. Give it 8-bit pixels and a palette, and it finds the best character and two colors for each cell.

## Two- and four-player deathmatch on Nightline

On the same board, sign in and choose **Doors → DOOM**. Press **D** to duel one other caller or **4** for a four-player free-for-all. Each mode has a separate queue. Each caller waits up to two minutes, and play starts once the chosen number of distinct accounts joins. Other matches can run at the same time. Solo is the default and keeps its own saves.

The four-player countdown shows each player's name and seat. The HUD shows your score and the best active score. Full-size displays also show P1 through P4 in joining order. A dash marks a player who left. If someone hangs up, their avatar leaves the map immediately. The other players keep their scores and continue playing. The last player remaining wins by forfeit.

The three-second countdown leads into the first map of the installed IWAD. Freedoom Phase 1 uses E1M1. Play to five frags or the highest score after five minutes. A tie at the time limit is a draw. Use **W/S** to move, **left/right** to turn, **A/D** to strafe, **F** to fire, **1–7** to change weapons and **E** or **Space** to use or respawn. **Esc**, **F12**, **Ctrl+X** or a disconnect leave the queue or forfeit the match. **Enter** dismisses the result.

Each match gets one server-side simulation at 35 tics per second. Each caller sees their own camera, HUD and independently paced graphics or text. A slow output link or a sysop interruption releases that caller’s controls while the match keeps running. There is no client game download or additional listening port. Deathmatch is silent and has no saves, pause menu, cheats or map exits. It needs four distinct deathmatch starts in the map. Standalone hosts continue to run solo. Earlier boards keep their existing solo or two-player choices.

See [the door protocol and tests](W10.9.md#two-player-door).

## Layout

- `engine/doom` is the C engine. `taf.c` is the platform layer. `npm run build` compiles it to `engine/doom.wasm`.
- `src` has `engine` (loads the WebAssembly), `audio`, `pixels`, `text`, `keyboard`, `player` (the app), and `host`, `cli`, `web` and `door` for running it.
- `web` is the page.

## What was tested

All 36 Freedoom Phase 1 levels load and run ten seconds of busy play. Saving, loading, menus, quitting, a Linux terminal, Telnet with four callers, and Chrome at desktop and phone sizes were checked by automated play.

Not tested: the original Doom files, Freedoom Phase 2, Windows Terminal, SyncTERM and SSH.

**Sound and music** go through TAF's audio engine, kept in `vendor/` until it is published. Music plays on an emulated FM card with the instruments in your game file. In a terminal it needs PipeWire, PulseAudio, ALSA, SoX or FFplay. Windows needs nothing extra, but sound there has not been tried yet.

Telnet and deathmatch are silent. In solo play a bulletin board’s web callers hear effects, and music if the board asks for it.

## License

GPL-2.0-or-later, because the engine is. That covers this whole project, including `src/pixels.js`. The engine is id Software's Doom by way of Chocolate Doom and [doomgeneric](https://github.com/ozkl/doomgeneric) (commit e257a09). Changes made here: raised limits, time and files handed to the host, menus and messages handed over as text, music handed to the host. Freedoom is a separate download under a BSD license.

## TAF 1.6 client controls

Local and Telnet sessions support `--bytes-per-second 64000` for a per-caller
soft output budget and `--diagnostics` for an opt-in end-of-session report.
See [client adoption](W10.9.md) for host options and the IPC boundary.

### Nightline WAD picker

The solo door scans games/ on each entry. Link that folder to persistent storage
or set DOOM_WAD_DIR to an absolute directory outside the app release. Place
unpacked, standalone Doom IWADs directly inside. PWAD add-ons require a base
game and are skipped. One game starts directly. With multiple games use Up/Down
or W/S and Enter, 1–9 for quick launch, or Escape to leave. Reopen the door
to see new uploads. Restart the worker after replacing the default IWAD.

DOOM_WAD sets the preferred file and the shared deathmatch game. The default
uses existing caller saves. Other games use separate folders keyed by their
lowercase filenames. Keep filenames and the default stable for save continuity.
