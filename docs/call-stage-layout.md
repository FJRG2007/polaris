# Call stage layout

How a call draws screen shares and games, and why.

## References

The reference behavior is Discord's voice and video calls.

- [Screen share focus](https://support.discord.com/hc/en-us/community/posts/360061078792-Screen-share-focus): a pressed stream takes the focused view, and the participant strip can be minimized so it stops taking room from the picture.
- [Focus and member list layouts](https://support.discord.com/hc/en-us/community/posts/360061056012-re-enable-focus-and-member-list-video-layouts-in-video-while-chat-is-visible): people expect the chat to stay beside the focused picture.
- [Several streams popped out](https://support.discord.com/hc/en-us/community/posts/360071186051-Pop-out-view-multiple-video-streams-at-once): one stream is focused at a time, with pop out and full screen for it.
- [Activity layout modes](https://docs.discord.com/developers/activities/development-guides/layout): an embedded app is drawn focused, in a grid tile or picture-in-picture, and has to adapt to each.
- [Activities guide](https://www.lilachbullock.com/how-to-use-discord-activities/) (third party): others in the call join from the activity's tile.

The support pages are community posts: no official article with exact tile sizes was found, so the sizes below are ours.

## What Polaris does

- Nothing shared: an even grid of 16:9 tiles, as large as the panel allows.
- A share or a game: one picture has the stage, at the largest 16:9 box that fits, letterboxed and never cropped. A game takes the whole stage where it is taller than wide (a phone held upright).
- Everything else waits in a strip under the stage (9rem tiles, scrolled sideways): the other streams and the game as thumbnails, then the people. Pressing a thumbnail gives it the stage. The strip can be hidden.
- Pressing the picture on the stage gives it the panel alone; pressing again brings the strip back.
- A stream keeps its sound, pop out (picture-in-picture where the browser has it) and full screen buttons.
- Several games run at once. Each one the reader is not in is a tile with a Join button; a person plays one at a time, and joining another leaves the first.
- A game shows its cover on its tile, and starting, joining and leaving one each have their own sound (under the stream and viewer switches).
- The conversation stays under the call (or beside it in a voice room). A staged call takes 78% of the column, a set height rather than a ceiling: a game has no height of its own and would be drawn at none.
- A game that something else has displaced keeps running out of sight, so it does not load again.

## Games in a call

A game with a page of its own is a sandboxed frame. A party game is one match and a live game one room, shared by the call and asked for through the app's `callPartySeat`.
