/**
 * What the booking, proposal, room, free/busy and answer services hand their
 * screens: plain JSON shapes. Instants travel as ISO strings.
 *
 * Pure types.
 */

import type { ResourceInfo } from "./wire";
import type { PartStat } from "../engine/types";
import type { Availability } from "../engine/booking";
import type { BookingQuestion, BookingRules, Vote } from "./scheduling-schemas";

/** A booking page as its owner edits it. */
export interface BookingPageView {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly location: string;
    readonly visibility: "link" | "public";
    readonly calendarId: string;
    readonly conflictIds: readonly string[];
    readonly durationMinutes: number;
    readonly slotMinutes: number;
    readonly bufferBefore: number;
    readonly bufferAfter: number;
    readonly noticeMinutes: number;
    readonly maxPerDay: number | null;
    readonly horizonDays: number;
    readonly timezone: string;
    readonly availability: Availability;
    readonly questions: readonly BookingQuestion[];
    readonly meetingLink: boolean;
    readonly enabled: boolean;
    readonly rules: BookingRules;
    /** Whether visitors need an access code. The code itself never leaves the
     *  server. */
    readonly hasAccessCode: boolean;
    readonly updatedAt: string;
    /** Confirmed bookings still ahead. */
    readonly upcoming: number;
    /** Somebody else's page this reader co-hosts: "view" sees it and its
     *  bookings, "edit" also changes it and cancels bookings. Absent on the
     *  reader's own pages. */
    readonly shared?: "view" | "edit";
    /** The hosts the page names, with their names: read with one page. */
    readonly hosts?: readonly { readonly id: string; readonly name: string }[];
}

/** One booking, as the page's owner sees it. */
export interface BookingView {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly start: string;
    readonly end: string;
    readonly status: "pending" | "requested" | "confirmed" | "declined" | "cancelled";
    readonly timezone: string;
    /** The questions' labels with the visitor's answers, in the page's order. */
    readonly answers: readonly { readonly label: string; readonly value: string }[];
    readonly objectId: string | null;
    readonly createdAt: string;
    /** The guests the visitor brought along. */
    readonly guests: readonly string[];
    /** The host a round-robin page gave it to; "" for the owner. */
    readonly hostName: string;
    /** Where the visitor gets text reminders; "" for none. */
    readonly phone: string;
}

/** A single-use link of a page, as its owner sees it. */
export interface BookingLinkView {
    readonly id: string;
    readonly label: string;
    readonly url: string;
    /** When somebody booked with it; null while it still works. */
    readonly usedAt: string | null;
    readonly createdAt: string;
}

/** A routing form as its owner edits it. */
export interface RoutingFormView {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly questions: readonly BookingQuestion[];
    readonly routes: readonly { questionId: string; value: string; pageId: string }[];
    readonly fallbackPageId: string | null;
    readonly fallbackMessage: string;
    readonly askContact: boolean;
    readonly enabled: boolean;
    readonly updatedAt: string;
}

/** A routing form as a visitor sees it. */
export interface PublicRoutingForm {
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly questions: readonly BookingQuestion[];
    readonly askContact: boolean;
    readonly ownerName: string;
    readonly ownerAvatar: string | null;
}

/** A booking page as a visitor sees it. Nothing about the owner's calendars. */
export interface PublicBookingPage {
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly location: string;
    readonly durationMinutes: number;
    readonly timezone: string;
    readonly horizonDays: number;
    /** First and last local date (page zone) it takes bookings on, if bounded. */
    readonly firstDate: string | null;
    readonly lastDate: string | null;
    readonly questions: readonly BookingQuestion[];
    readonly ownerName: string;
    /** The host's photo, only when their privacy settings show it to anybody. */
    readonly ownerAvatar: string | null;
    /** Behind an access code not given yet: description and questions held back. */
    readonly locked: boolean;
    /** The host approves each booking before it counts. */
    readonly requiresApproval: boolean;
    /** People one slot takes. */
    readonly seats: number;
    /** The lengths offered, shortest first; one means no choice. */
    readonly durations: readonly number[];
    /** Guests one visitor may add; 0 when the page takes none. */
    readonly guests: number;
    /** Each time says how many seats are left in it. */
    readonly showSeatsLeft: boolean;
    /** Times stay in the page's zone; the visitor cannot change it. */
    readonly lockTimezone: boolean;
    /** The visitor may leave a phone number for reminders by text. */
    readonly textReminders: boolean;
    /** Opened through a single-use link: "open" books once, "used" no more. */
    readonly once: "open" | "used" | null;
}

/** One open slot. */
export interface SlotView {
    readonly start: string;
    readonly end: string;
    /** On a page that shows them, the seats still free in it. */
    readonly seatsLeft?: number;
}

/** A booking as its manage link shows it. */
export interface ManagedBooking {
    readonly state:
        | "pending"
        | "requested"
        | "expired"
        | "confirmed"
        | "declined"
        | "cancelled"
        | "past";
    /** Which token opened it: the confirmation link or the manage link. */
    readonly via: "confirm" | "manage";
    readonly name: string;
    readonly start: string;
    readonly end: string;
    readonly timezone: string;
    readonly page: PublicBookingPage;
    /** What the manage link may still do, by the page's rules and cutoff. */
    readonly canCancel: boolean;
    readonly canReschedule: boolean;
    readonly cutoffMinutes: number;
    /** Shown once the booking is confirmed, and where the visitor goes next. */
    readonly confirmationMessage: string;
    readonly redirectUrl: string;
}

/** A proposal in its owner's list. */
export interface ProposalSummary {
    readonly id: string;
    readonly title: string;
    readonly status: "open" | "closed";
    readonly dates: number;
    readonly participants: number;
    readonly answered: number;
    readonly updatedAt: string;
}

/** A proposal opened by its owner: every date, every participant, every vote. */
export interface ProposalView {
    readonly id: string;
    readonly title: string;
    readonly description: string;
    readonly location: string;
    readonly durationMinutes: number;
    readonly timezone: string;
    readonly notify: boolean;
    readonly status: "open" | "closed";
    readonly calendarId: string | null;
    readonly objectId: string | null;
    readonly dates: readonly { readonly id: string; readonly start: string }[];
    readonly participants: readonly {
        readonly id: string;
        readonly name: string;
        readonly email: string;
        readonly required: boolean;
        readonly internal: boolean;
        readonly respondedAt: string | null;
        readonly votes: Readonly<Record<string, Vote>>;
    }[];
}

/** A proposal as one participant's vote link shows it. */
export interface VotePageView {
    readonly title: string;
    readonly description: string;
    readonly location: string;
    readonly durationMinutes: number;
    readonly timezone: string;
    readonly status: "open" | "closed";
    readonly organizer: string;
    readonly participantName: string;
    readonly dates: readonly { readonly id: string; readonly start: string }[];
    readonly votes: Readonly<Record<string, Vote>>;
    /** When closed: the date chosen, if any. */
    readonly chosen: string | null;
}

/** A room or a piece of equipment. */
export interface RoomView {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly color: string;
    readonly email: string;
    readonly resource: ResourceInfo;
}

/** A room with whether it is free for the time asked about. */
export interface RoomAvailability extends RoomView {
    readonly free: boolean;
}

/** One person's answer in a free/busy question. */
export interface FreeBusyPerson {
    /** What was asked for: the address, or the account id. */
    readonly key: string;
    readonly name: string;
    /** `ok`: their busy time follows; `unavailable`: not somebody the reader may
     *  look up (or no Polaris account) - said the same way for both, so the
     *  answer never tells whether an account exists. */
    readonly status: "ok" | "unavailable";
    readonly busy: readonly {
        readonly start: string;
        readonly end: string;
        readonly type: "BUSY" | "BUSY-TENTATIVE" | "BUSY-UNAVAILABLE";
    }[];
    /** Outside their working hours inside the window. */
    readonly away: readonly { readonly start: string; readonly end: string }[];
}

export interface FreeBusyView {
    readonly from: string;
    readonly to: string;
    readonly people: readonly FreeBusyPerson[];
    /** Times everybody with an answer is free and at work, when a length was asked. */
    readonly suggestions: readonly { readonly start: string; readonly end: string }[];
}

/** An invitation as its answer link shows it. */
export interface RsvpView {
    readonly title: string;
    readonly description: string;
    readonly location: string;
    readonly conference: string;
    readonly organizer: string;
    readonly start: string;
    readonly end: string;
    readonly allDay: boolean;
    readonly startDate: string | null;
    readonly endDate: string | null;
    readonly timezone: string;
    readonly recurring: boolean;
    readonly cancelled: boolean;
    readonly email: string;
    readonly partstat: PartStat;
    /** The next occurrences of a series, for answering one of them. */
    readonly occurrences: readonly {
        readonly key: string;
        readonly start: string;
        readonly allDay: boolean;
    }[];
}
