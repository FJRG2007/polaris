# BUG-0356: Soundboard emojis pile up on the presser's face

**Reported:** 2026-12-08, in a call.
**Area:** Chat calls, soundboard.

## What was seen

Playing several soundboard sounds in a row made their emojis appear one after
another over the presser's avatar and keep going long after the presses
stopped.

## Cause

Every play added a cue to the call's list of reactions on screen. After three
seconds a sound's cue was only taken off once no clip of that person was still
sounding (`clipBusy(from)`, added for BUG-0324). A person's clips cut one
another off, so while they kept pressing a clip of theirs was always sounding,
and every earlier cue stayed on their face, stacked, until the last clip ended.

## Fix

`withShown` (`apps/web/src/app/(app)/chat/call-signals.ts`) decides what is on
screen once a cue lands: a sound replaces that person's previous sound cue, the
way the sound itself replaces the previous clip, and no person has more than
`MAX_SHOWN_PER_PERSON` reactions drawn at once. `use-sfu-call.ts` uses it in
`show`.

## Verification

- `test/chat/soundboard/cue-pileup.test.ts`: twenty presses leave one cue; other
  people's cues and this person's reactions stay; reactions cap at six.
- Not exercised in a live call.
