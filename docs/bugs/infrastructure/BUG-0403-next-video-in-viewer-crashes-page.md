# BUG-0403: Moving to the next video in the Drive viewer took the whole page down

- Area: Drive, Media player
- Status: Fixed, watching
- Reported: 2026-12-16 (owner)
- Where: `dashboard/apps/web/src/components/media-player.tsx`

## Seen

In the photo layout of a Drive folder, with a video open in the viewer, the
arrow to the next file replaced the page with "This page stopped working" and
`Failed to execute 'removeChild' on 'Node': The node to be removed is not a
child of this node.`

## Cause

The player keyed the `<video>` element on its source, so a new file mounts a
new element. Plyr, once built, moves that element into a frame of its own
(`.plyr`). On the next file React removed the old element from the parent it
had rendered it into, where it no longer was, and the DOM threw. The effect
that destroys the player runs after that removal, too late to put the element
back.

## Fix

The key moved to a wrapper `div` React owns, around the element. A new source
now drops the wrapper, and with it whatever Plyr built inside it. The same
applies to audio.

## Guard

`test/components/media-player.test.tsx` ("moving on to the next file"): the
Plyr mock now moves the element into a frame as the real one does, and the test
swaps the source; it fails on the old code with the same error.
