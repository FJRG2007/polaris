# BUG-0327: An opened video was cut off at the bottom on a smaller screen

- Area: Chat, Drive, media player
- Status: Fixed
- Reported: 2026-12-07, by people using Polaris, confirmed by the owner
- Where: `dashboard/apps/web/src/components/media-player.tsx`, `video-viewer.tsx`, `video-preview.tsx`, `app/(app)/chat/clip-dialog.tsx`, `app/(app)/drive/viewer/media-view.tsx`

## What happened

A video opened from a chat message, on a laptop or any short window, ran off
the bottom of the screen: the lower part of the picture and the player's
controls could not be seen, so the video could not be watched whole. Upright
(phone) videos were cut on almost any screen.

## Cause

The player is as wide as its box and as tall as the video's shape makes it.
The viewer limited only its width (`max-w-5xl`), never its height, so a tall
picture was drawn taller than the window, inside a full-screen layer that does
not scroll.

## Fix

`MediaPlayer` takes `maxVideoHeight`; the video is capped to it and the picture
keeps its shape inside (`object-contain`) - never stretched or cropped - so the
whole frame and the controls stay on screen. Full screen is not capped. Set in
the chat video viewer, the clip dialog, the Drive viewer and an attached clip
drawn in place.

The chat viewer also sizes the player to the video's shape (`onShape`), the
way WhatsApp, Telegram and Discord open a video: an upright clip opens as a
narrow player that fits the window's height, not a narrow picture between wide
black bars.
