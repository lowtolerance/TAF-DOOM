# DOOM by instruction

An experiment, January 2027. Doom runs on the server. The client gets no pictures. It gets the rooms, where the camera and the things are, and artwork once, and draws every frame itself. **With the artwork there, the picture is Doom's own to the last pixel.**

## Results

Picture, sound effects and music. Freedoom 1's four recorded games, 24,228 frames at 35 a second.

| Line | Bytes a second used | Picture still plain colors | After the first minute |
| --- | ---: | ---: | ---: |
| No limit | 4,700 to 9,400 on average, 600 to 670 at the median frame | none | none |
| 56k (6,000 bytes a second) | 4,700 to 6,000 | 6 to 18% | 0.5 to 6% |
| 33.6k (4,200) | 4,200 | 13 to 32% | 2 to 13% |
| 14.4k (1,800) | 1,800 | 56 to 72% | 46 to 67% |
| 9,600 baud (1,200) | 1,200 | 76 to 79% | 76 to 78% |

- **The game itself is about 30 bytes a frame, 1.1 KB a second.** The rest is artwork and sounds, each sent once: 0.9 to 1.4 MB for a recording.
- No wrong pixel reached the client in those recordings, or in 76,292 frames of made-up play on all 68 Freedoom levels with the map and menus in use. In the recordings the server had to send 684 pixels, out of 1.5 billion, that the renderer got wrong. The ones looked at came from Doom reading past the end of a picture.
- At modem speeds walls, floors and things start as flat colors and fill in, most visible first. Those frames are not exact until their artwork is there.
- Waits: at 56k, 3 to 5% of frames are over 50 ms late, and a new area can hold one up for about a second. At 9,600 baud a game left running falls many seconds behind, so the page makes the game wait for the line instead.
- On this machine the server half takes about 3 to 4 ms a frame, of which roughly half is its copy of the client, and the client 2 to 3 ms.
- These are packet bytes. Terminal framing, real modems and button lag have not been measured.

## How it works

- `engine/doom/taf_rbi.c` notes what each frame drew: the parts of the level it visited, moving floors and lights, the things in view, the weapon, and stamps, boxes and lines on the flat screen.
- `src/rbi/host.js` sends what is new. Level parts go out as they are first seen, so the client never holds the whole map. Things standing still cost nothing. Walking is guessed from momentum, so a steady run needs almost no numbers.
- `src/rbi/rooms.js` draws walls, floors, ceilings and cutouts. It knows nothing of monsters, rules or game files.
- The server keeps a copy of the client, compares every picture with Doom's, and repairs what differs.
- `src/rbi/wire.js` codes each number by what that kind of number has been lately. A still frame is an empty packet.
- `src/rbi/squash.js` packs artwork by looking at neighboring pixels. Sprites come out 41% smaller than with DEFLATE, walls 31%. Packed once, shared by every caller.

## Where it lives

`rooms.js` follows Doom's order of work and rounding too closely to be anything but a derivative, so it is GPL and stays in this repository. It is not part of the MIT engine in TAF.

## Before this could be a door

- Relay does not have this renderer, and the negotiation does not mention it.
- A late joiner, or a caller who reconnects, starts from nothing. Artwork kept from an earlier visit would make a second game at 14.4k look right from the start.
- The client checks ranges and sizes, and 1,500 streams of random bytes did not hang it. That is not a security review.
- Single player only. Views smaller than full width, low detail and added PWAs have not been tried.

## Try it

    npm run get-game
    node experiments/rbi/check.mjs games/freedoom1.wad demo1
    node experiments/rbi/check.mjs games/freedoom2.wad 7 2000 --rate 6000
    node experiments/rbi/page/build.mjs games/freedoom1.wad out/     # then serve out/
