/**
 * What the booking, proposal, room, free/busy and answer screens send, checked
 * the same way on both sides: the form checks it as it is typed, the action
 * checks it again before anything runs.
 *
 * A refinement's message is a catalog key (`booking.validation.*` and the like)
 * so either side shows it in the reader's language; `issueKey` picks it out.
 *
 * Pure: shared by screens and server.
 */

import { z } from "zod";
import { availabilitySchema } from "../engine/schemas";
import { cleanText, colorSchema, isKnownZone, nameSchema, uuidSchema } from "./schemas";

/** Normalize an address the way every calendar screen stores it. */
export function normalizeAddress(value: string): string {
    return value
        .trim()
        .replace(/^mailto:/i, "")
        .toLowerCase();
}

/** An email address: trimmed, lowercased, then checked. */
export const emailSchema = z
    .string()
    .transform(normalizeAddress)
    .pipe(
        z
            .string()
            .min(1, "booking.validation.emailNeeded")
            .max(320)
            .email("booking.validation.email")
    );

/** A person's name as they typed it: cleaned, each word capitalized. */
export function normalizePersonName(value: string): string {
    return cleanText(value)
        .split(" ")
        .map((word) => (word ? word[0]!.toLocaleUpperCase() + word.slice(1) : word))
        .join(" ");
}

export const personNameSchema = z
    .string()
    .transform(normalizePersonName)
    .pipe(z.string().min(1, "booking.validation.nameNeeded").max(120));

/** A zone Intl knows; required here, since a page has to say where its hours are. */
export const requiredZoneSchema = z
    .string()
    .trim()
    .max(64)
    .refine((zone) => zone !== "" && isKnownZone(zone), "bookingPage.validation.zone");

/** Free text of one paragraph or more, trimmed, bounded. */
const prose = (max: number) =>
    z
        .string()
        .max(max)
        .transform((value) => value.trim());

/** A one-line text that may be empty. */
const line = (max: number) => z.string().transform(cleanText).pipe(z.string().max(max));

/** What a booking page's address ends in. */
export const slugSchema = z
    .string()
    .trim()
    .toLowerCase()
    .pipe(
        z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/, "bookingPage.validation.slugForm")
    );

// ---------------------------------------------------------------- booking pages

/** short / long text, a phone number, one of several (a dropdown: "choice";
 *  radio buttons: "radio"), several of several ("multi"), and one box to tick. */
export const QUESTION_KINDS = [
    "short",
    "long",
    "phone",
    "choice",
    "radio",
    "multi",
    "checkbox"
] as const;

/** The kinds a visitor picks from a list the page gives. */
export const LISTED_KINDS: readonly QuestionKind[] = ["choice", "radio", "multi"];

/** How a multiple-choice answer is kept: the options picked, one per line. */
export const MULTI_SEPARATOR = "\n";

/** What a ticked box answers. */
export const CHECKED = "yes";

/** A phone number as people write it: digits, spaces, dashes, dots,
 *  parentheses and an optional leading plus. */
export const PHONE = /^\+?[0-9][0-9 ().-]{4,30}[0-9]$/;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const questionSchema = z
    .object({
        id: z.string().regex(/^[a-z0-9]{4,16}$/),
        label: z
            .string()
            .transform(cleanText)
            .pipe(z.string().min(1, "bookingPage.validation.questionLabel").max(200)),
        kind: z.enum(QUESTION_KINDS),
        required: z.boolean(),
        options: z
            .array(z.string().transform(cleanText).pipe(z.string().min(1).max(100)))
            .max(20)
            .default([])
    })
    .superRefine((question, context) => {
        if (LISTED_KINDS.includes(question.kind) && question.options.length < 2) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["options"],
                message: "bookingPage.validation.optionsNeeded"
            });
        }
        if (new Set(question.options).size !== question.options.length) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["options"],
                message: "bookingPage.validation.optionTwice"
            });
        }
    });

export type BookingQuestion = z.infer<typeof questionSchema>;

export const VISIBILITIES = ["link", "public"] as const;

/** A local date, `YYYY-MM-DD`, that exists. */
const localDateSchema = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "bookingPage.validation.date")
    .refine(
        (date) => new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date,
        "bookingPage.validation.date"
    );

/** When a page takes bookings: `horizonDays` ahead of today ("rolling"), only
 *  between two dates ("range"), or with no end ("indefinite"). */
export const DATE_RANGE_KINDS = ["rolling", "range", "indefinite"] as const;

/** Reminders a page can send, in minutes before the start. */
export const REMINDER_CHOICES = [15, 60, 120, 1440, 2880, 10_080] as const;

/** What a per-booker limit counts: the bookings still ahead, or every booking
 *  in the current week, month or ever. */
export const BOOKER_PERIODS = ["upcoming", "week", "month", "ever"] as const;

/** Where a visitor goes once their booking is confirmed: only an https address,
 *  so the page never forwards to a script or a downgrade. */
const redirectSchema = z
    .string()
    .trim()
    .max(2000)
    .refine((value) => {
        if (value === "") return true;
        try {
            return new URL(value).protocol === "https:";
        } catch {
            return false;
        }
    }, "bookingPage.validation.redirect");

const cap = z.number().int().min(1).max(1000).nullable().default(null);

/** How a page with more than one host books: the owner alone ("single"), every
 *  host at once, a slot offered only when all are free ("collective"), or one
 *  free host per booking, taken in turn ("roundRobin"). */
export const HOST_MODES = ["single", "collective", "roundRobin"] as const;
export type HostMode = (typeof HOST_MODES)[number];

/** Lengths a visitor may pick besides the page's own: Calendly offers up to
 *  four in all. */
export const MAX_EXTRA_DURATIONS = 3;

/** Guests one booker may add, Calendly's own ceiling. */
export const MAX_GUESTS = 10;

/** Follow-up emails one page sends after a meeting. */
export const MAX_FOLLOW_UPS = 3;

/** A follow-up email: sent `afterMinutes` after the meeting ends, its subject
 *  and body filled in from the booking (`fillTemplate`). */
export const followUpSchema = z.object({
    id: z.string().regex(/^[a-z0-9]{4,16}$/),
    afterMinutes: z
        .number()
        .int()
        .min(0)
        .max(60 * 24 * 30),
    subject: z
        .string()
        .transform(cleanText)
        .pipe(z.string().min(1, "bookingPage.validation.followUpSubject").max(200)),
    body: z
        .string()
        .max(4000)
        .transform((value) => value.trim())
        .pipe(z.string().min(1, "bookingPage.validation.followUpBody"))
});

export type FollowUp = z.infer<typeof followUpSchema>;

/**
 * The rules beyond weekly hours. Every field has a default, and `{}` - what
 * every page made before these existed carries - parses to the behavior those
 * pages already had.
 */
export const bookingRulesSchema = z
    .object({
        requiresApproval: z.boolean().default(false),
        dateRange: z
            .object({
                kind: z.enum(DATE_RANGE_KINDS),
                from: localDateSchema.nullable().default(null),
                to: localDateSchema.nullable().default(null)
            })
            .default({ kind: "rolling", from: null, to: null }),
        excluded: z
            .array(z.object({ from: localDateSchema, to: localDateSchema }))
            .max(60)
            .default([]),
        maxPerWeek: cap,
        maxPerMonth: cap,
        seats: z.number().int().min(1).max(500).default(1),
        bookerLimit: z
            .object({
                max: z.number().int().min(1).max(100).nullable(),
                period: z.enum(BOOKER_PERIODS)
            })
            .default({ max: null, period: "upcoming" }),
        allowCancel: z.boolean().default(true),
        allowReschedule: z.boolean().default(true),
        changeCutoffMinutes: z
            .number()
            .int()
            .min(0)
            .max(60 * 24 * 30)
            .default(0),
        confirmationMessage: prose(2000).default(""),
        redirectUrl: redirectSchema.default(""),
        reminders: z
            .array(
                z
                    .number()
                    .int()
                    .refine((value) => (REMINDER_CHOICES as readonly number[]).includes(value))
            )
            .max(3)
            .default([])
            .transform((list) => [...new Set(list)].sort((a, b) => b - a)),
        /** Lengths offered besides the page's own; the visitor picks one. */
        durationOptions: z
            .array(z.number().int().min(5).max(720))
            .max(MAX_EXTRA_DURATIONS)
            .default([])
            .transform((list) => [...new Set(list)].sort((a, b) => a - b)),
        guests: z
            .object({
                allowed: z.boolean(),
                max: z.number().int().min(1).max(MAX_GUESTS)
            })
            .default({ allowed: false, max: MAX_GUESTS }),
        /** On a page with seats, how many are left is shown beside each time. */
        showSeatsLeft: z.boolean().default(true),
        /** Times are always shown in the page's zone; the visitor cannot change it. */
        lockTimezone: z.boolean().default(false),
        /** The redirect address gets the booking's details as query parameters. */
        redirectPassDetails: z.boolean().default(false),
        hosts: z
            .object({
                mode: z.enum(HOST_MODES),
                userIds: z.array(uuidSchema).max(20)
            })
            .default({ mode: "single", userIds: [] })
            .transform((hosts) => ({ ...hosts, userIds: [...new Set(hosts.userIds)] })),
        followUps: z.array(followUpSchema).max(MAX_FOLLOW_UPS).default([]),
        /** The visitor may leave a phone number for the reminders by text. */
        textReminders: z.boolean().default(false)
    })
    .superRefine((rules, context) => {
        if (rules.seats > 1 && rules.durationOptions.length > 0)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["durationOptions"],
                message: "bookingPage.validation.durationsSeats"
            });
        if (rules.hosts.mode !== "single" && rules.hosts.userIds.length === 0)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["hosts"],
                message: "bookingPage.validation.hostsNeeded"
            });
        if (rules.hosts.mode === "roundRobin" && rules.seats > 1)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["hosts"],
                message: "bookingPage.validation.roundRobinSeats"
            });
        if (new Set(rules.followUps.map((entry) => entry.id)).size !== rules.followUps.length)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["followUps"],
                message: "bookingPage.validation.followUpTwice"
            });
        if (rules.dateRange.kind === "range") {
            const { from, to } = rules.dateRange;
            if (!from || !to || to < from)
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["dateRange"],
                    message: "bookingPage.validation.range"
                });
        }
        rules.excluded.forEach((range, index) => {
            if (range.to < range.from)
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["excluded", index],
                    message: "bookingPage.validation.range"
                });
        });
    });

export type BookingRules = z.infer<typeof bookingRulesSchema>;

/** Every rule at its default: what a page with no stored rules follows. */
export const DEFAULT_RULES: BookingRules = bookingRulesSchema.parse({});

/** Read stored rules: anything unreadable falls back to the defaults rather
 *  than closing the page. */
export function readRules(raw: string): BookingRules {
    try {
        const parsed = bookingRulesSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : DEFAULT_RULES;
    } catch {
        return DEFAULT_RULES;
    }
}

/** A booking page's access code as the owner types it: "" takes it away. */
export const accessCodeSchema = z
    .string()
    .trim()
    .max(64)
    .refine((code) => code === "" || code.length >= 4, "bookingPage.validation.accessCode");

export const bookingPageInputSchema = z
    .object({
        title: nameSchema,
        slug: slugSchema.optional(),
        description: prose(4000),
        location: line(500),
        visibility: z.enum(VISIBILITIES),
        calendarId: uuidSchema,
        conflictIds: z.array(uuidSchema).max(20),
        durationMinutes: z.number().int().min(5).max(720),
        slotMinutes: z.number().int().min(5).max(720),
        bufferBefore: z.number().int().min(0).max(240),
        bufferAfter: z.number().int().min(0).max(240),
        noticeMinutes: z
            .number()
            .int()
            .min(0)
            .max(60 * 24 * 60),
        maxPerDay: z.number().int().min(1).max(100).nullable(),
        horizonDays: z.number().int().min(1).max(365),
        timezone: requiredZoneSchema,
        availability: availabilitySchema,
        questions: z.array(questionSchema).max(20),
        meetingLink: z.boolean(),
        enabled: z.boolean(),
        rules: bookingRulesSchema.default({}),
        /** Absent keeps the code the page has; "" takes it away. */
        accessCode: accessCodeSchema.optional()
    })
    .superRefine((page, context) => {
        if (new Set(page.questions.map((question) => question.id)).size !== page.questions.length) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["questions"],
                message: "bookingPage.validation.questionTwice"
            });
        }
        const open = Object.values(page.availability.weekly).some((ranges) => ranges.length > 0);
        if (!open)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["availability"],
                message: "bookingPage.validation.noHours"
            });
    });

export type BookingPageInput = z.infer<typeof bookingPageInputSchema>;

/** The answers a page's questions ask for: required ones filled, a choice one
 *  of the offered options, nothing that is not a question. */
export function answersSchemaFor(questions: readonly BookingQuestion[]) {
    return z.record(z.string(), z.string().max(4000)).transform((raw, context) => {
        const answers: Record<string, string> = {};
        for (const question of questions) {
            const value =
                question.kind === "long"
                    ? (raw[question.id] ?? "").trim()
                    : cleanText(raw[question.id] ?? "");
            if (!value) {
                if (question.required) {
                    context.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: [question.id],
                        message: "booking.validation.answerNeeded"
                    });
                }
                continue;
            }
            if (
                (question.kind === "choice" || question.kind === "radio") &&
                !question.options.includes(value)
            ) {
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: [question.id],
                    message: "booking.validation.choice"
                });
                continue;
            }
            if (question.kind === "multi") {
                const picked = [
                    ...new Set(
                        (raw[question.id] ?? "")
                            .split(MULTI_SEPARATOR)
                            .map((option) => cleanText(option))
                            .filter(Boolean)
                    )
                ];
                if (picked.some((option) => !question.options.includes(option))) {
                    context.addIssue({
                        code: z.ZodIssueCode.custom,
                        path: [question.id],
                        message: "booking.validation.choice"
                    });
                    continue;
                }
                answers[question.id] = question.options
                    .filter((option) => picked.includes(option))
                    .join(MULTI_SEPARATOR);
                continue;
            }
            if (question.kind === "checkbox") {
                if (value !== CHECKED) {
                    if (question.required)
                        context.addIssue({
                            code: z.ZodIssueCode.custom,
                            path: [question.id],
                            message: "booking.validation.answerNeeded"
                        });
                    continue;
                }
                answers[question.id] = CHECKED;
                continue;
            }
            if (question.kind === "phone" && !PHONE.test(value)) {
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: [question.id],
                    message: "booking.validation.phone"
                });
                continue;
            }
            answers[question.id] = value.slice(0, question.kind === "long" ? 4000 : 500);
        }
        return answers;
    });
}

/** What a visitor sends to hold a slot. The answers are checked against the
 *  page's own questions separately (`answersSchemaFor`). */
export const bookingRequestSchema = z.object({
    slug: slugSchema,
    start: z.string().datetime({ offset: true }),
    name: personNameSchema,
    email: emailSchema,
    note: prose(2000),
    answers: z.record(z.string(), z.string().max(4000)),
    timezone: requiredZoneSchema,
    /** The page's access code, when it has one. */
    code: z.string().trim().max(64).default(""),
    /** A field no person sees or fills: anything in it is a script. */
    website: z.string().max(0, "booking.validation.bot").default(""),
    /** The length picked, on a page that offers several; absent is the page's own. */
    durationMinutes: z.number().int().min(5).max(720).optional(),
    /** People the booker brings along, on a page that allows guests. */
    guests: z
        .array(emailSchema)
        .max(MAX_GUESTS, "booking.validation.tooManyGuests")
        .default([])
        .transform((list) => [...new Set(list)]),
    /** Where to text the reminders, on a page that sends them; "" for none. */
    phone: z
        .string()
        .transform(cleanText)
        .pipe(
            z
                .string()
                .max(32)
                .refine((value) => value === "" || PHONE.test(value), "booking.validation.phone")
        )
        .default(""),
    /** A single-use link's token, when the visitor came through one. */
    once: z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,64}$/)
        .optional()
}).superRefine((request, context) => {
    if (request.guests.includes(request.email))
        context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["guests"],
            message: "booking.validation.guestIsYou"
        });
});

export type BookingRequest = z.infer<typeof bookingRequestSchema>;

/** A token handed out in a link: confirm, manage, answer, vote. */
export const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/);

// ---------------------------------------------------------------- proposals

export const proposalParticipantSchema = z.object({
    email: emailSchema,
    name: z.string().transform(cleanText).pipe(z.string().max(120)),
    required: z.boolean()
});

export const proposalInputSchema = z
    .object({
        title: nameSchema,
        description: prose(4000),
        location: line(500),
        durationMinutes: z
            .number()
            .int()
            .min(5)
            .max(24 * 60),
        timezone: requiredZoneSchema,
        notify: z.boolean(),
        participants: z
            .array(proposalParticipantSchema)
            .min(1, "proposals.validation.noParticipants")
            .max(50),
        dates: z
            .array(z.string().datetime({ offset: true }))
            .min(1, "proposals.validation.noDates")
            .max(30)
    })
    .superRefine((proposal, context) => {
        const emails = proposal.participants.map((participant) => participant.email);
        if (new Set(emails).size !== emails.length) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["participants"],
                message: "proposals.validation.invitedTwice"
            });
        }
        const starts = proposal.dates.map((date) => new Date(date).getTime());
        if (new Set(starts).size !== starts.length) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["dates"],
                message: "proposals.validation.dateTwice"
            });
        }
    });

export type ProposalInput = z.infer<typeof proposalInputSchema>;

export const VOTES = ["yes", "maybe", "no"] as const;
export type Vote = (typeof VOTES)[number];

export const voteInputSchema = z.object({
    token: tokenSchema,
    votes: z.record(uuidSchema, z.enum(VOTES)).refine((votes) => Object.keys(votes).length <= 30)
});

// ---------------------------------------------------------------- rooms

export const roomInputSchema = z.object({
    name: nameSchema,
    type: z.enum(["room", "equipment"]),
    capacity: z.number().int().min(1).max(100_000).nullable(),
    building: line(120),
    floor: line(60),
    features: z
        .array(z.string().transform(cleanText).pipe(z.string().min(1).max(60)))
        .max(20)
        .transform((list) => [...new Set(list)]),
    color: colorSchema,
    description: prose(2000)
});

export type RoomInput = z.infer<typeof roomInputSchema>;

// ---------------------------------------------------------------- free/busy

/** The widest window free/busy answers: two months of a find-a-time grid. */
export const FREEBUSY_MAX_DAYS = 62;

/** People one free/busy question may name. */
export const FREEBUSY_MAX_PEOPLE = 30;

export const freeBusyRequestSchema = z
    .object({
        emails: z.array(emailSchema).max(FREEBUSY_MAX_PEOPLE).default([]),
        userIds: z.array(uuidSchema).max(FREEBUSY_MAX_PEOPLE).default([]),
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true }),
        zone: requiredZoneSchema,
        durationMinutes: z
            .number()
            .int()
            .min(5)
            .max(24 * 60)
            .optional()
    })
    .refine(
        (input) =>
            input.emails.length + input.userIds.length > 0 &&
            input.emails.length + input.userIds.length <= FREEBUSY_MAX_PEOPLE
    )
    .refine((input) => {
        const span = new Date(input.to).getTime() - new Date(input.from).getTime();
        return span > 0 && span <= FREEBUSY_MAX_DAYS * 86_400_000;
    });

export type FreeBusyRequest = z.infer<typeof freeBusyRequestSchema>;

// ---------------------------------------------------------------- answers

export const rsvpInputSchema = z.object({
    token: tokenSchema,
    partstat: z.enum(["ACCEPTED", "TENTATIVE", "DECLINED"]),
    recurrenceKey: z.string().max(40).nullable()
});

/** The catalog key a refused value carries, when it carries one of ours. */
export function issueKey(issues: readonly { message: string }[]): string | null {
    const message = issues[0]?.message ?? "";
    return /^(booking|bookingPage|proposals|rooms|vote|rsvp|freeBusy|routing)\.validation\.[A-Za-z]+$/.test(
        message
    )
        ? message
        : null;
}
