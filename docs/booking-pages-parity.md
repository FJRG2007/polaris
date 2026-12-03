# Booking pages: what a page creator can set, against Calendly

The Calendar app's booking pages (`/cal/book/<slug>`), compared setting by
setting with a Calendly event type. Written from Calendly's help center as it
stood in 2026; where Calendly's own behavior is not certain it says so rather
than guessing. Status is what a Polaris page does today.

| Setting | Calendly | Polaris |
| --- | --- | --- |
| Name, description, location | Yes | Yes |
| Duration | Yes, one or several for the invitee to pick | One per page (several: missing) |
| Start-time increments | Yes | Yes |
| Buffer before / after | Yes | Yes |
| Minimum scheduling notice | Yes | Yes |
| Date range: rolling days, between two dates, indefinitely | Yes | Yes |
| Weekly hours and date-specific hours | Yes | Yes |
| Closed days (holiday ranges) | Through date-specific hours | Yes, as date ranges |
| Daily limit | Yes | Yes |
| Weekly and monthly limits | Not documented as an event-type setting | Yes |
| Limit per invitee | Not native | Yes: per email and per signed-in account, upcoming / week / month / total |
| Time zone shown to the invitee | Detected, changeable, can be locked | Detected from the browser, changeable; mails, reminders and notices in each recipient's zone (locking: missing) |
| Calendars checked for conflicts | Yes | Yes |
| Add to calendar | Yes | Yes (booking calendar) |
| Invitee questions: one line, multiple lines, phone, radio, checkboxes, dropdown | Yes | Yes, plus a single checkbox; required flag and order |
| Allow invitees to add guests | Yes | Missing |
| Group event (seats) | Yes, with remaining spots | Yes: seats per slot, one shared event; remaining count not shown |
| Collective / round robin across hosts | Yes | Missing (co-hosts can view and edit a page, not share a slot) |
| Secret (link only) vs listed | Yes | Yes |
| Turn a page on and off | Yes | Yes |
| Requires confirmation by the host | Not native | Yes: host approves or declines in Polaris, booker sees it pending and is mailed either way |
| Access code / password | Not native | Yes, hashed, throttled guesses |
| Confirmation page message | Yes | Yes |
| Redirect after booking | Yes (optionally passing event details) | Yes, https only (passing details: missing) |
| Email confirmation | Yes | Yes, and the booker confirms their address first |
| Email reminders | Yes, customizable timing | Yes: up to 3 of 15 min, 1 h, 2 h, 1 day, 2 days, 1 week |
| Text (SMS) reminders | Yes, paid plans | Missing: Polaris has no SMS channel |
| Follow-up emails, workflows | Yes | Missing |
| Invitee cancel / reschedule | Yes | Yes, each switchable, with a cutoff in hours |
| Cancellation policy text | Yes | Covered by the confirmation message |
| Meeting link | Zoom, Meet, Teams and others | Polaris meeting link |
| Payments | Stripe, PayPal | Missing |
| Routing forms, meeting polls, single-use links | Yes | Missing (meeting polls exist as proposals) |
| Prefill from the URL or a signed-in account | URL parameters | Signed-in Polaris account fills name and email and sees its own busy times (URL parameters: missing) |
| Embed | Yes | Missing |
| Anti-abuse | Not documented | Email confirmation, 15-minute holds, per-IP and per-email throttles, Dymo email and IP checks when the integration is on, a hidden field for scripts |

## Why some are still missing

- **SMS reminders and payments** need a channel or a provider Polaris does not
  have; adding one is its own feature with its own setup.
- **Several durations, guests, round robin and collective pages** change what a
  booking is (more than one length, more than one invitee or host per booking)
  and need their own data model.
- **Routing forms, workflows, embed, single-use links and URL prefill** are
  separate surfaces; none blocks booking.
