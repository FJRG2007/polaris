# BUG-0568: A click on Sign in did nothing when the QR code arrived at that moment

- Area: Sign-in screen
- Status: Fixed, watching
- Reported: 2027-01-01 (the Polar Code end-to-end run, stuck on the sign-in screen)
- Related: BUG-0098

## Seen

Name and password typed, Sign in pressed, and the screen stayed as it was: no
error, no request sent. Pressing it again worked.

## Cause

The user code under the QR had no line of its own until the code was opened. The
card is centered on the page, so when the code arrived the card grew and the
Sign in button moved up. A press that began before the move and ended after it
landed on two different elements, and the browser reported no click. In the
recorded run the code was drawn between the start and the end of the click.

## Fix

The line is there from the first frame, empty until the code is. Test:
`test/auth/qr-sign-in-panel.test.tsx`.
