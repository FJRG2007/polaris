# Games

Installable app `arcade`, shown as Games, at `/games`. Each game is a page of its
own, built by `scripts/build-games.mjs` into `.assets/<game>` and served from the
app's bundle:

```
/api/app-bundles/arcade/current/assets/<game>/index.html
```

`gameFrameSrc(game)` in `src/games/registry.ts` returns that address. Nothing
from a game is loaded until a frame opens it. The page's other files are named by
their content hash and cached for good; the page itself is checked again on every
load.

## Party games

Quiz, Three in a row, Four in a row, Sea battle and the board classics (Gomoku,
Reversi, Checkers, Dots and boxes, Mancala) are the app's own screens
(`screens/party`), not framed pages. One state machine (`lib/party/engine.ts`)
runs them all: the server holds it for games across devices
(`lib/party/match-store.ts`, in memory, so a restart ends the games in progress)
and the screen runs it for pass-and-play and against the computer. Phones join at
`/play/<code>`; the host chooses whether somebody without an account may.

The board classics keep their rules and computer player in `lib/party/boards`
and share one screen (`screens/party/board-view.tsx`). Gomoku counts five or
more in a row as a win unless a house rule says otherwise.

Twin Cards (`lib/party/memory`) and Mine Scout (`lib/party/mines`) seat one to
four. The server keeps the deal and the mines; a seat's view names no card that
lies face down and no mine that has not gone off. A daily board is derived from
the date alone, so it is the same for everybody and not a secret.

Every party game has house rules. Each rules module declares its options
(`lib/party/rules/options.ts`), `lib/party/house-rules.ts` checks them on both
sides, the server keeps them with the match, and an account can save its own per
game (`/api/arcade/rules`).

Keyboard and gamepad go through `lib/party/input.ts`: a controller's own button
mapping is another `InputMapping` passed to `useGameInput`.

## Embed contract

A game runs in an `<iframe>`. In a call it is sandboxed with `allow-scripts`
only, so its page has an opaque origin and the browser can run it out of the
dashboard's process: a same-origin frame shares the dashboard's main thread, and
building the city froze the call and the whole tab. On the game's own page the
frame stays same-origin, since an opaque origin has no storage and the game
keeps its saved place, quality and sound there. The game and the page that frames it talk over
`window.postMessage`. The game posts to `location.origin` (its URL's origin, the
dashboard's) and accepts only messages from `parent` at that origin; the host
posts with `"*"` to the frame's own window and accepts only messages whose
`event.source` is that window, from origin `"null"` (or its own). Bundle files
are served with `Access-Control-Allow-Origin: *`, since the page's module, data
and fonts are cross-origin reads from an opaque origin.

The host learns the game's window from `event.source` of the first message the
game sends, or from `iframe.contentWindow`.

From the game to the host:

| `type`                     | Fields                                                                         | When                                                  |
| -------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `polaris-game:hello`       |                                                                                | Once, as the page starts: asks for `setup`            |
| `polaris-game:progress`    | `stage`: `"data"`, `"build"` or `"compile"`; `done`: 0 to 1                    | While loading, in stage order                         |
| `polaris-game:ready`       |                                                                                | Once, when the first frame is on screen               |
| `polaris-game:failed`      | `reason`: `"graphics"` (no WebGPU or WebGL2), `"data"`, `"error"`              | Before `ready`, which takes it back                   |
| `polaris-game:state`       | `x`, `y`, `z`, `heading` (radians, -pi to pi), `mode`, `speed` (m/s), `lamps`?, `aim`? | Up to ten times a second, while joined                |
| `polaris-game:exit`        |                                                                                | The reader chose Exit game in the menu                |
| `polaris-game:call-action` | `action`: `"mic"`, `"leave-game"` or `"leave-call"`                            | The reader used a call control from the game's menu   |
| `polaris-game:rooms`       |                                                                                | The reader chose Play with others on the start screen |
| `polaris-game:look`        | `look`: `{ outfit, glider }`                                                    | Equipped in the locker; the page saves it to the account |

From the host to the game:

| `type`                 | Fields                                                      | Effect                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `polaris-game:setup`   | `locale`, `messages` (the game's catalog), `exit`, `rooms`, `look`  | The game's words in the reader's language; `exit` offers Exit game in its menu; `rooms` (`"on"`, `"denied"` or `"off"`) offers Play with others. Sent on `hello` and on every change of language |
| `polaris-game:join`    | `self`: `{ id, name }`                                      | Starts sending `state`. Sent again to every page that starts in the frame                                                                                                                                                                           |
| `polaris-game:players` | `players`: `[{ id, name, x, y, z, heading, mode, lamps?, aim? }]` | Everyone else in the session. Replaces the previous list, so a missing player is removed                                                                                                         |
| `polaris-game:leave`   |                                                             | Stops sending `state` and removes every marker                                                                                                                                                   |
| `polaris-game:call`    | `controls` (boolean), `micOn`                               | Offers the call's microphone, Back to the call and Leave the call in the game's menu while `controls` is true. Sent once the game is ready and on every change of the microphone                 |

`mode` is one of `person`, `car`, `cyclist` or `helicopter`. `id` is at most 128
characters and `name` at most 64. The game draws at most 32 other players, skips
any entry that does not fit these rules, and skips its own `id`.

`aim` is optional, on `state` and on each player: `true` only while a weapon
is raised on foot.

`lamps` is optional, on `state` and on each player: `{ brake, reverse, signal }`
for a car's lamps - `brake` 0 (off) to 1 (full), `reverse` true or false,
`signal` 1 (left indicator), -1 (right) or 0. It carries the indicator side, not
its blink: whoever draws the car makes it blink. The game sends it only while a
lamp is lit, and missing means every lamp is off, so a position without it is
the shape it was before lamps existed. The call drops a position whose `lamps`
does not fit; the game reads a `lamps` it cannot use as every lamp off.

`GameFrame` (`src/screens/game-frame.tsx`) draws the frame, a loading line until
the first `progress` (from then on the game's own loading screen is the one on
screen), and the failure from `failed` until a `ready` replaces it. A graphics device the browser resets after `ready` is the game's own to show: it stops drawing and puts its loading screen back with a Reload button, without a message to the host. On `ready` it
moves the keyboard focus into the frame, unless the reader is in a field, dialog,
menu or list elsewhere on the page; the first driving key does the same later. A game's
catalog is the namespace named by its id in `messages/<locale>/`. A call screen that runs a game inside a
call draws the app's `call-activity` slot (`{ gameId }`), then relays `join`,
`players` and `state` between that frame and the call.

## Controllers

USB and Bluetooth controllers are read through one module,
`src/lib/controllers/input.ts` (its header documents the API), by New York and
any other game. The family (Xbox, PlayStation, Nintendo, a single Joy-Con,
other) comes from `Gamepad.id` and picks the button labels and which button
confirms. Players remap at `/games/controllers`; the result is saved to their
account (`/api/arcade/controllers`), cached in the browser, and sent to a game's
page with `polaris-game:setup`.

## Phone pads and a TV

A game asks for a code with `polaris-game:pad-open` and says
`polaris-game:pad-ready` once it listens, so a phone that paired while it loaded
is told to it again. A pad is one session: a page that reloads, a TV show that
asks again and the phone that holds it all come back to the same pad.

A game opened on a television has `?screen=tv` in its address. New York then
starts on Low, draws at most 1280 pixels wide and plays with the TV's remote
(`engine/tv-remote.js`): the d-pad moves, OK is the pad's A, Back opens the menu
and holding Back leaves (the TV app sends a page a `GoBack` key and leaves when
nothing takes it).

## Real-time games

Tide Pool and Firefly Maze (`src/lib/live`, `src/screens/live`) share one
deterministic simulation that runs at 20 steps a second on the server for a room,
or in the page for a game against the computer. A screen sends only what its
player wants (`POST /api/arcade/live/<code>/input`) and is sent frames over
server-sent events: in the pool, only what is near the viewer and only what
changed; in the maze, everyone's place and the dew gathered since the last one.
The screen glides between frames and runs the reader's own piece slightly ahead.
Rooms live in memory and are bounded (`lib/live/rooms.ts`): 40 rooms, two an
owner, 50 people and 100 computer players a pool, 800 bodies across all rooms.
