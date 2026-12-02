/**
 * What the Calendar hands to people, registered from its manifest
 * (`polaris.shareSubjects` in package.json). Imported for its effect by the
 * extension and the access code on the server, and by the screens that open the
 * share dialog in the browser, so both know the words before anything is
 * shared.
 *
 * - `calendar.calendar`: a calendar handed to an organization's role, seeing
 *   every detail or also changing its events. People and teams keep their own
 *   table (CalendarShare, with its four levels); a grant here is only a role.
 * - `calendar.booking`: a booking page handed to a co-host, seeing it and every
 *   booking made through it, or also changing how it books and canceling
 *   bookings. The calendars it books into, duplicating and deleting stay with
 *   its owner.
 */

import manifest from "../../package.json";
import { registerAppShareSubjects, type AppShareSubject } from "@polaris/core";

registerAppShareSubjects(manifest.polaris.id, manifest.polaris.shareSubjects as readonly AppShareSubject[]);
