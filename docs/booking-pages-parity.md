# Booking pages: what a page creator can set, against Calendly

The Calendar app's booking pages (`/cal/book/<slug>`), compared setting by
setting with a Calendly event type. Written from Calendly's help center as it
stood in 2026; where Calendly's own behavior is not certain it says so rather
than guessing. Status is what a Polaris page does today.

| Setting | Calendly | Polaris |
| --- | --- | --- |
| Name, description, location | Yes | Yes |
| Duration | Yes, one or up to four for the invitee to pick | Yes: the page's length plus up to 3 more; the invitee picks one before the time (not on group pages, as in Calendly) |
| Start-time increments | Yes | Yes |
| Buffer before / after | Yes | Yes |
| Minimum scheduling notice | Yes | Yes |
| Date range: rolling days, between two dates, indefinitely | Yes | Yes |
| Weekly hours and date-specific hours | Yes | Yes |
| Closed days (holiday ranges) | Through date-specific hours | Yes, as date ranges |
| Daily limit | Yes | Yes |
| Weekly and monthly limits | Not documented as an event-type setting | Yes |
| Limit per invitee | Not native | Yes: per email and per signed-in account, upcoming / week / month / total |
| Time zone shown to the invitee | Detected, changeable, can be locked | Detected from the browser, changeable, or locked to the page's zone; mails, reminders and notices in each recipient's zone |
| Calendars checked for conflicts | Yes | Yes |
| Add to calendar | Yes | Yes (booking calendar) |
| Invitee questions: one line, multiple lines, phone, radio, checkboxes, dropdown | Yes | Yes, plus a single checkbox; required flag and order |
| Allow invitees to add guests | Yes, up to 10 | Yes, up to 10 (the owner sets the limit); each guest is on the event, so gets the invitation and every change |
| Group event (seats) | Yes, with remaining spots | Yes: seats per slot, one shared event, seats left shown beside each time (switchable) |
| Collective / round robin across hosts | Yes | Yes: hosts are the page's co-hosts. Collective offers a time only when every host is free and invites them all; round robin gives each booking to a free host, fewest bookings first (equal distribution), and re-picks on a move |
| Secret (link only) vs listed | Yes | Yes |
| Turn a page on and off | Yes | Yes |
| Requires confirmation by the host | Not native | Yes: host approves or declines in Polaris, booker sees it pending and is mailed either way |
| Access code / password | Not native | Yes, hashed, throttled guesses |
| Confirmation page message | Yes | Yes |
| Redirect after booking | Yes (optionally passing event details) | Yes, https only, optionally with the details under Calendly's names (`event_type_name`, `event_start_time`, `invitee_full_name`, `invitee_email`, `assigned_to`, `answer_N`); after the email is confirmed |
| Email confirmation | Yes | Yes, and the booker confirms their address first |
| Email reminders | Yes, customizable timing | Yes: up to 3 of 15 min, 1 h, 2 h, 1 day, 2 days, 1 week |
| Text (SMS) reminders | Yes, paid plans | Yes, switchable: the invitee may leave a phone number, and the page's reminders also go by text through the owner's own SMS sender (Settings, email and SMS). Offered only while that sender works |
| Follow-up emails, workflows | Yes | Follow-up emails: up to 3 per page, each some hours after the meeting ends, with `{{invitee_name}}`, `{{event_name}}`, `{{event_date}}`, `{{event_time}}`, `{{host_name}}`. Other workflow triggers and actions: missing |
| Invitee cancel / reschedule | Yes | Yes, each switchable, with a cutoff in hours |
| Cancellation policy text | Yes | Covered by the confirmation message |
| Meeting link | Zoom, Meet, Teams and others | Polaris meeting link |
| Payments | Stripe, PayPal | Missing: Polaris has no provider that takes payments (see below) |
| Routing forms, meeting polls, single-use links | Yes | Routing forms (`/cal/route/<slug>`: questions, rules tried in order, a fallback page or message; answers and contact carried to the page), single-use links (book once, then stop; they open a page behind an access code). Meeting polls exist as proposals |
| Prefill from the URL or a signed-in account | URL parameters | `?name=` (or `first_name` and `last_name`), `?email=`, `?a1=`..`?a10=` for the questions in order; and a signed-in Polaris account fills name and email and sees its own busy times |
| Embed | Yes | Yes: an inline frame and a button that opens the page over the site, both copied from the page's editor; only `/cal/embed/book/<slug>` may be framed by other sites |
| Anti-abuse | Not documented | Email confirmation, 15-minute holds, per-IP and per-email throttles, Dymo email and IP checks when the integration is on, a hidden field for scripts |

## Why some are still missing

- **Payments**: Polaris has no provider that charges a card. Finance reads
  bank and PayPal transactions; nothing takes a payment. Adding Stripe or
  PayPal checkout is its own integration with its own setup, so the row stays
  missing rather than half done.
- **Workflows beyond follow-up emails** (other triggers, texts to hosts,
  webhooks) are not built; the follow-ups reuse the reminders' mail path.

## Sources

Calendly help center, read 2026-12: multiple durations
(help.calendly.com/hc/en-us/articles/33887518584471), group events and
remaining spots (calendly.com/help/group-event-type-overview), single-use
links (calendly.com/help/how-to-create-a-single-use-link), pre-filling
invitee information (calendly.com/help/how-to-pre-fill-invitee-information-in-your-calendly-link),
redirect with event details
(calendly.com/help/how-to-redirect-invitees-to-another-site-after-booking),
routing form prefill (help.calendly.com/hc/en-us/articles/16094842050711).
Guests, the locked time zone, round robin and embed follow Calendly's event
type settings as the help center describes them; where its exact behavior was
not documented (the redirect's full parameter list), the names come from what
Calendly's community threads show and are stated as such.
