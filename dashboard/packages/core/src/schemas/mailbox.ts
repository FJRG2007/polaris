/**
 * Everything the Mail app accepts from a browser.
 *
 * A mail client takes more typed input than anything else in Polaris - a host,
 * a port, a password, a list of addresses, a regular expression somebody wrote
 * for a filter - and most of it is then handed to a socket or to another
 * person's mail server. So the shapes are declared once here and used on both
 * sides: the form validates against them as somebody types, and the server
 * validates against them again before anything is opened or sent.
 *
 * The address schema is the one worth reading. It is deliberately not a strict
 * RFC 5322 parser: real mailboxes exist that a strict parser refuses, and a
 * client that will not let somebody write to an address their old client wrote
 * to every day is a broken client. It refuses what cannot be a mailbox and
 * accepts the rest, and the server that has to deliver it is the authority on
 * anything finer.
 */

import {
    MAIL_ADDRESS_FIELDS,
    MAIL_ADDRESS_PARTS,
    MAIL_ADDRESSED_VALUES,
    MAIL_FILTER_LIMITS,
    MAIL_HEADER_NAME,
    MAIL_YES_NO_FIELDS,
    mailNeedsValue,
    mailOperatorsFor,
    mailPatternProblem,
    mailSubjectShape,
    mailTakesValues,
    mailTellsCapitals,
    type MailAddressPart,
    type MailRuleField,
    type MailRuleOperator
} from "../mailbox.js";
import { z } from "zod";
import { DEFAULT_MAIL_SORT, MAIL_SORTS } from "../mailbox-list.js";
import { MAIL_REACTION_MOST_RECIPIENTS, isMailReaction } from "../mail-reaction.js";

/** The trim-then-lowercase every address goes through before it is compared,
 *  stored, or sent. One function so the browser and the server agree on what
 *  "the same address" means. */
export function normalizeMailAddress(value: string): string {
    return value.trim().toLowerCase();
}

/** The display name beside an address, trimmed and stripped of the characters
 *  that would split a header if they reached one. */
export function normalizeMailName(value: string): string {
    return value
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * The shape of an address, for every validator in Polaris that reads one.
 *
 * One @, a local part of the characters an unquoted mailbox may use, and a
 * domain made of host labels with a dot in it. Letters in any script are
 * allowed on both sides, since internationalized mailboxes are real. What it
 * refuses is what no mailbox can have unquoted - a comma, a semicolon,
 * brackets, a space - which is exactly what a slip of the finger leaves
 * behind: `ana@example.com,` is a typo, not an address.
 */
export const MAIL_ADDRESS_PATTERN =
    /^[\p{L}\p{N}!#$%&'*+/=?^_`{|}~.-]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]{2,}$/u;

export const mailAddress = z
    .string()
    .transform(normalizeMailAddress)
    .pipe(
        z
            .string()
            .min(3, "That is not an email address")
            .max(320)
            .regex(MAIL_ADDRESS_PATTERN, "That is not an email address")
    );

export const mailDisplayName = z.string().transform(normalizeMailName).pipe(z.string().max(120));

/** A recipient as the composer holds one. */
export const mailRecipient = z.object({
    name: mailDisplayName.default(""),
    address: mailAddress
});

export const mailRecipientList = z
    .array(mailRecipient)
    .max(200, "That is more recipients than one message should carry");

export const mailHost = z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .pipe(
        z
            .string()
            .min(1, "Name the server")
            .max(253)
            .regex(/^[a-z0-9._:-]+$/, "That is not a server name")
    );

export const mailPort = z.coerce.number().int().min(1).max(65535);

export const mailSocketSecurity = z.enum(["tls", "starttls", "none"]);

const serverSettings = z.object({
    host: mailHost,
    port: mailPort,
    security: mailSocketSecurity
});

/**
 * How an account proves who it is.
 *
 * `oauth` names a linked account the person already authorized, so no secret is
 * typed here at all and none is stored beyond the one the connection already
 * holds. `password` is everything else, and on most of the big services that
 * means an app password rather than the sign-in one.
 */
export const mailAuthKind = z.enum(["password", "oauth"]);

/** Adding an account the manual way: the person typed the servers, or Polaris
 *  worked them out and they accepted them. */
export const mailAccountSetupSchema = z
    .object({
        address: mailAddress,
        /** What the sender line says. Blank falls back to the Polaris profile
         *  name, which is what somebody would have typed anyway. */
        displayName: mailDisplayName.default(""),
        /** What to call it in the rail when somebody has three. Blank is the
         *  address. */
        label: z.string().transform(normalizeMailName).pipe(z.string().max(60)).default(""),
        auth: mailAuthKind,
        /** The linked account authorizing this, for `oauth`. */
        connectionId: z.string().uuid().nullable().default(null),
        /** The mailbox password or app password, for `password`. Never returned
         *  by any read. */
        password: z.string().min(1).max(1024).optional(),
        /** The login the servers expect, where it is not the address. Plenty of
         *  hosting panels use a separate one. */
        username: z.string().trim().max(320).default(""),
        imap: serverSettings,
        smtp: serverSettings,
        /** The provider slug this was recognized as, for the settings that
         *  differ per service. Empty for a server nobody recognized. */
        provider: z.string().trim().max(40).default("")
    })
    .superRefine((value, context) => {
        if (value.auth === "password" && !value.password) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["password"],
                message: "Enter the password for this mailbox"
            });
        }
        if (value.auth === "oauth" && !value.connectionId) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["connectionId"],
                message: "Choose the authorized account this mailbox belongs to"
            });
        }
    });

export type MailAccountSetup = z.infer<typeof mailAccountSetupSchema>;

/** Asking Polaris where an address's mail lives, before any password is typed. */
export const mailDiscoverySchema = z.object({ address: mailAddress });

/** When a signature goes in without being asked for: never, on a message
 *  somebody starts, or on replies and forwards as well. */
export const mailSignatureAuto = z.enum(["never", "new", "always"]);

export const MAIL_SIGNATURE_AUTO_LABELS: Readonly<Record<string, string>> = {
    never: "Only when I insert it",
    new: "On messages I start",
    always: "On everything, replies included"
};

/** What can be changed about an account after it exists. Servers and credentials
 *  are changed by reconnecting it, not edited in place: a half-changed account
 *  is one that syncs against one server and sends through another. */
export const mailAccountEditSchema = z.object({
    displayName: mailDisplayName.default(""),
    label: z.string().transform(normalizeMailName).pipe(z.string().max(60)).default(""),
    /** The dot beside it in the rail. */
    color: z
        .string()
        .trim()
        .regex(/^#[0-9a-fA-F]{6}$/, "That is not a color")
        .nullable()
        .default(null),
    /** Whether new mail here is announced. Off for the account somebody keeps
     *  only to read a newsletter in. */
    notify: z.boolean().default(true),
    /** How often the server is asked, in seconds, when it does not push. */
    pollSeconds: z.coerce.number().int().min(60).max(3600).default(300),
    /** Whether this account's mail appears in the unified views. */
    unified: z.boolean().default(true),
    /** Whether a copy of what is sent is filed into Sent by Polaris. Off for the
     *  services that file it themselves, or the mailbox ends up with two. */
    appendToSent: z.boolean().default(true),
    signature: z.string().max(20000).default(""),
    /** Whether the signature goes above the quoted history or below it. Above is
     *  what everybody expects; below is what a mailing list expects. */
    signatureAboveQuote: z.boolean().default(true),
    /** When it goes in without being asked for. A signature that has to be
     *  inserted by hand every time is one nobody ever sends. */
    signatureAuto: mailSignatureAuto.default("new"),
    /**
     * How long this mailbox's trash keeps what was thrown away, in days.
     *
     * Thirty by default, which is what every mail service does and what anybody
     * who has used one expects. Zero is "until somebody empties it", which is
     * what Polaris did before this existed - so it is a real answer rather than
     * an absent one, and the screen offers it.
     *
     * Capped at a year: past that it is not a bin being tidied, it is an archive
     * somebody should be filing into a folder.
     */
    trashKeepDays: z.coerce.number().int().min(0).max(365).default(30)
});

/** What the screen offers, and what each one means. */
export const MAIL_TRASH_KEEP_CHOICES: readonly { readonly days: number; readonly label: string }[] =
    [
        { days: 0, label: "Until I empty it" },
        { days: 1, label: "After a day" },
        { days: 7, label: "After 7 days" },
        { days: 30, label: "After 30 days" },
        { days: 60, label: "After 60 days" },
        { days: 90, label: "After 90 days" }
    ];

/**
 * A change to a mailbox's settings, of only the fields a screen actually sent.
 *
 * The full schema above defaults every missing field, and the screens send one
 * switch at a time - so saving "In the shared inbox" used to write "new" over
 * whatever somebody had chosen for when their signature goes in, because that
 * switch did not send it and the default filled it in. Every field here is
 * optional with no default: absent means "leave it as it is".
 */
export const mailAccountPatchSchema = z.object({
    displayName: mailDisplayName.optional(),
    label: z.string().transform(normalizeMailName).pipe(z.string().max(60)).optional(),
    color: z
        .string()
        .trim()
        .regex(/^#[0-9a-fA-F]{6}$/, "That is not a color")
        .nullable()
        .optional(),
    notify: z.boolean().optional(),
    pollSeconds: z.number().int().min(60).max(3600).optional(),
    unified: z.boolean().optional(),
    appendToSent: z.boolean().optional(),
    signature: z.string().max(20000).optional(),
    signatureAboveQuote: z.boolean().optional(),
    signatureAuto: mailSignatureAuto.optional(),
    /** Whether a delegate who may reply sends as this address rather than on
     *  its behalf. */
    delegateSendAs: z.boolean().optional(),
    /** Left out of this patch once, so the trash setting on the mailboxes
     *  screen was dropped on the way in and never saved. */
    trashKeepDays: z.number().int().min(0).max(365).optional()
});

export type MailAccountPatch = z.infer<typeof mailAccountPatchSchema>;

/**
 * Changing how an existing mailbox connects: what it is called, its servers, its
 * login and - only when one is typed - its password.
 *
 * The address is not in it. It is what the mailbox is: every message, folder,
 * rule and send-as address held for it hangs off that one mailbox, and a
 * different address is a different mailbox whose mail would land in this one's
 * copy. Somebody whose sign-in name changed changes the login instead; a new
 * address is added as a new mailbox.
 *
 * A blank password keeps the one already stored, for the servers and login it
 * was entered for - a change to any of them needs it typed again. Whether there
 * is one to keep is the server's question, because only it knows what is stored.
 */
export const mailAccountUpdateSchema = z
    .object({
        displayName: mailAccountEditSchema.shape.displayName,
        label: mailAccountEditSchema.shape.label,
        color: mailAccountEditSchema.shape.color,
        auth: mailAuthKind,
        connectionId: z.string().uuid().nullable().default(null),
        /** Blank keeps the stored one. Never returned by any read. */
        password: z.string().max(1024).default(""),
        username: z.string().trim().max(320).default(""),
        imap: serverSettings,
        smtp: serverSettings
    })
    .superRefine((value, context) => {
        if (value.auth === "oauth" && !value.connectionId) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["connectionId"],
                message: "Choose the authorized account this mailbox belongs to"
            });
        }
    });

export type MailAccountUpdate = z.infer<typeof mailAccountUpdateSchema>;

/** The out-of-office reply. Off means the fields are kept and nothing is sent. */
export const mailVacationSchema = z
    .object({
        enabled: z.boolean().default(false),
        subject: z.string().trim().max(200).default(""),
        body: z.string().max(20000).default(""),
        startsAt: z.coerce.date().nullable().default(null),
        endsAt: z.coerce.date().nullable().default(null),
        /** How long before the same person is answered again. Days, because an
         *  hour turns a mailing list into an argument. */
        repeatDays: z.coerce.number().int().min(1).max(90).default(7)
    })
    .superRefine((value, context) => {
        if (value.enabled && !value.body.trim()) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["body"],
                message: "Write what it should say"
            });
        }
        if (value.startsAt && value.endsAt && value.endsAt <= value.startsAt) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["endsAt"],
                message: "It has to end after it starts"
            });
        }
    });

/** A second address the same mailbox may send from. */
export const mailIdentitySchema = z.object({
    address: mailAddress,
    displayName: mailDisplayName.default(""),
    replyTo: z.union([mailAddress, z.literal("")]).default(""),
    signature: z.string().max(20000).default(""),
    isDefault: z.boolean().default(false)
});

/* -------------------------------------------------------------------------- */
/* Composing                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The most one attachment may be.
 *
 * Twenty-five megabytes is what the large services accept, and refusing to send
 * something the recipient's server would have taken is worse than a refusal
 * somebody understands. Anything bigger belongs in Drive with a link.
 *
 * Declared here rather than beside the upload code so the composer can say so
 * before a file is chosen: a limit only the server knows is a limit somebody
 * finds out about after waiting for an upload.
 */
export const MAIL_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * The most one archive being imported may be.
 *
 * Nothing to do with what a mail server accepts: an archive is read here and
 * appended message by message, so the only ceiling that matters is what this
 * server can hold while it reads one. And it genuinely holds it - the file is
 * read whole, decoded to a string and split into an array of messages, which is
 * several times the file resident at once. A ceiling well above that is not a
 * limit, it is an out-of-memory waiting for the day somebody uses it.
 *
 * Fifty megabytes is comfortably ten thousand messages, which is most people's
 * whole archive, and the screen says to split anything larger and bring the
 * parts in one after another.
 */
export const MAIL_MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;

/** A file already uploaded and waiting to be attached, by its id. */
const attachmentIds = z.array(z.string().uuid()).max(50);

export const mailComposeSchema = z
    .object({
        accountId: z.string().uuid(),
        /** Which of the account's addresses this is sent from. Absent is the
         *  account's own. */
        identityId: z.string().uuid().nullable().default(null),
        to: mailRecipientList,
        cc: mailRecipientList.default([]),
        bcc: mailRecipientList.default([]),
        replyTo: z.union([mailAddress, z.literal("")]).default(""),
        subject: z.string().transform(normalizeMailName).pipe(z.string().max(500)).default(""),
        /** The message as Markdown, which is what every editor in Polaris
         *  produces. It becomes both the HTML part and, stripped, the text one. */
        body: z.string().max(1_000_000).default(""),
        attachmentIds: attachmentIds.default([]),
        /** The message being replied to, so the headers can name it and the
         *  conversation stays one conversation. */
        inReplyToId: z.string().uuid().nullable().default(null),
        /** True when this is a forward rather than a reply, which changes only
         *  what the quoted part says. */
        forward: z.boolean().default(false),
        /** When to send it. Null is now. */
        sendAt: z.coerce.date().nullable().default(null),
        /** Ask for a read receipt. Off by default and stays that way unless
         *  somebody deliberately turns it on: it is the thing this app blocks
         *  other people from doing. */
        requestReceipt: z.boolean().default(false),
        /** The draft this replaces, so sending it clears the saved copy. */
        draftId: z.string().uuid().nullable().default(null),
        /** Made by the sending device for a send it kept while Polaris could
         *  not be reached, so a replay after a lost answer is answered with the
         *  message already queued instead of sending it twice. */
        sendKey: z.string().uuid().optional(),
        /** One emoji when this is a reaction to `inReplyToId` rather than a
         *  reply - see `mail-reaction`. "" for everything anybody wrote. */
        reaction: z
            .string()
            .trim()
            .max(64)
            .refine((value) => !value || isMailReaction(value), "Pick one emoji")
            .default("")
    })
    .superRefine((value, context) => {
        if (value.reaction && !value.inReplyToId) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["reaction"],
                message: "Say which message this reacts to"
            });
        }
        if (
            value.reaction &&
            value.to.length + value.cc.length + value.bcc.length > MAIL_REACTION_MOST_RECIPIENTS
        ) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["reaction"],
                message: "Too many people on this message to react to it"
            });
        }
        if (value.to.length + value.cc.length + value.bcc.length === 0) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["to"],
                message: "Say who it goes to"
            });
        }
        if (value.sendAt && value.sendAt.getTime() < Date.now() - 60_000) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["sendAt"],
                message: "That time has passed"
            });
        }
    });

export type MailCompose = z.infer<typeof mailComposeSchema>;

/** A draft on its way to being saved. Everything is optional because a draft is
 *  saved constantly and is nearly always incomplete. */
export const mailDraftSchema = z.object({
    id: z.string().uuid().nullable().default(null),
    accountId: z.string().uuid(),
    identityId: z.string().uuid().nullable().default(null),
    to: mailRecipientList.default([]),
    cc: mailRecipientList.default([]),
    bcc: mailRecipientList.default([]),
    replyTo: z.union([mailAddress, z.literal("")]).default(""),
    subject: z.string().transform(normalizeMailName).pipe(z.string().max(500)).default(""),
    body: z.string().max(1_000_000).default(""),
    attachmentIds: attachmentIds.default([]),
    inReplyToId: z.string().uuid().nullable().default(null),
    forward: z.boolean().default(false),
    sendAt: z.coerce.date().nullable().default(null),
    requestReceipt: z.boolean().default(false),
    /** A key of the composer's own, so a draft written while Polaris could not
     *  be reached, and saved again when it answers, is still one draft. */
    draftKey: z.string().uuid().optional()
});

/* -------------------------------------------------------------------------- */
/* Acting on messages                                                          */
/* -------------------------------------------------------------------------- */

export const mailMessageAction = z.enum([
    "read",
    "unread",
    "star",
    "unstar",
    "important",
    "unimportant",
    "archive",
    "trash",
    // Out of the trash, into the folder it was deleted from.
    "restore",
    "delete",
    "junk",
    "not-junk",
    "inbox"
]);

/**
 * What the messages named stand for.
 *
 * A screen that lists conversations names one by a message inside it, so an
 * action from that screen has to say which of the two it meant. Read and Unread
 * are the conversation; everything else is the messages themselves, because a
 * conversation lives in several folders at once and a move is about a folder.
 * `folder` is that move aimed at a row: every message of the conversation in
 * the same folder as the one named, and nothing in any other folder.
 */
export const mailActionScope = z.enum(["message", "conversation", "folder"]);

/** Anything done to a set of messages at once. The list is capped because every
 *  one of them is a round trip to somebody's mail server. */
export const mailActionSchema = z.object({
    messageIds: z.array(z.string().uuid()).min(1).max(500),
    action: mailMessageAction,
    scope: mailActionScope.default("message")
});

/**
 * What a delegate who may manage a lent mailbox does to its inbox: mark,
 * star, archive, file as junk, put in the trash. Never a permanent delete,
 * a restore or a move to a folder of the holder's choosing - those stay with
 * the holder, as they do in Gmail and Outlook delegation.
 */
export const MAIL_DELEGATE_ACTIONS = [
    "read",
    "unread",
    "star",
    "unstar",
    "archive",
    "junk",
    "trash"
] as const;

export type MailDelegateAction = (typeof MAIL_DELEGATE_ACTIONS)[number];

export const mailDelegateActionSchema = z.object({
    accountId: z.string().uuid(),
    messageIds: z.array(z.string().uuid()).min(1).max(100),
    action: z.enum(MAIL_DELEGATE_ACTIONS)
});

/**
 * A message a delegate writes from a lent mailbox. Narrower than the holder's
 * composer: no other identity, no attachments (an upload belongs to whoever
 * made it), no reaction, no read receipt. The From line is the mailbox's own.
 */
export const mailDelegateComposeSchema = z
    .object({
        accountId: z.string().uuid(),
        to: mailRecipientList,
        cc: mailRecipientList.default([]),
        bcc: mailRecipientList.default([]),
        subject: z.string().transform(normalizeMailName).pipe(z.string().max(500)).default(""),
        body: z.string().max(1_000_000).default(""),
        inReplyToId: z.string().uuid().nullable().default(null),
        draftId: z.string().uuid().nullable().default(null)
    })
    .superRefine((value, context) => {
        if (value.to.length + value.cc.length + value.bcc.length === 0) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["to"],
                message: "Add somebody to send it to"
            });
        }
    });

export type MailDelegateCompose = z.infer<typeof mailDelegateComposeSchema>;

/**
 * Pinning a conversation to the top of every list, or muting it.
 *
 * Both are about the conversation rather than a message, and neither is
 * something a mail server has a word for - so they are Polaris' own and nothing
 * is sent anywhere. Named by the messages the screen is showing, the way every
 * other action is, and resolved to their conversations on the server. At least
 * one of the two has to be said, or the request asks for nothing.
 */
export const mailConversationStateSchema = z
    .object({
        messageIds: z.array(z.string().uuid()).min(1).max(500),
        pinned: z.boolean().optional(),
        muted: z.boolean().optional()
    })
    .refine((value) => value.pinned !== undefined || value.muted !== undefined, {
        message: "Say whether to pin or mute."
    });

/**
 * Emptying the trash, or the spam folder, on purpose.
 *
 * Named by mailbox rather than by message: this is the whole folder, on the
 * server, including everything older than the window Polaris keeps. No mailbox
 * named means every mailbox on the screen, which is what the merged view is.
 */
export const mailEmptyFolderSchema = z.object({
    role: z.enum(["trash", "junk"]),
    accountIds: z.array(z.string().uuid()).max(50).default([])
});

export const mailMoveSchema = z.object({
    messageIds: z.array(z.string().uuid()).min(1).max(500),
    folderId: z.string().uuid(),
    /** `folder` when the ids name conversation rows: every message of each
     *  conversation in the same folder moves with it. */
    scope: z.enum(["message", "folder"]).default("message")
});

export const mailSnoozeSchema = z.object({
    messageIds: z.array(z.string().uuid()).min(1).max(500),
    /** Null wakes it now. */
    until: z.coerce.date().nullable()
});

export const mailLabelSchema = z.object({
    name: z.string().transform(normalizeMailName).pipe(z.string().min(1, "Give it a name").max(60)),
    color: z
        .string()
        .trim()
        .regex(/^#[0-9a-fA-F]{6}$/, "That is not a color")
        .default("#6366f1")
});

export const mailLabelApplySchema = z.object({
    messageIds: z.array(z.string().uuid()).min(1).max(500),
    labelId: z.string().uuid(),
    applied: z.boolean()
});

/* -------------------------------------------------------------------------- */
/* Rules                                                                       */
/* -------------------------------------------------------------------------- */

export const mailRuleField = z.enum([
    "from",
    "to",
    "cc",
    "recipient",
    "subject",
    "body",
    "list",
    "header",
    "attachment",
    "size",
    "reply-to",
    "addressed",
    "anywhere",
    "attachment-name",
    "attachment-type",
    "age",
    "read",
    "starred",
    "spam-score"
]);

/** Which part of a sender or recipient a condition looks at. */
export const mailAddressPart = z.enum(
    MAIL_ADDRESS_PARTS as [MailAddressPart, ...MailAddressPart[]]
);

export const mailRuleOperator = z.enum([
    "contains",
    "not-contains",
    "is",
    "is-not",
    "starts-with",
    "ends-with",
    "matches",
    "greater-than",
    "less-than",
    "similar",
    "exists",
    "not-exists"
]);

type ConditionLike = {
    field: MailRuleField;
    operator: MailRuleOperator;
    value: string;
    header?: string;
    alternatives?: string[];
    caseSensitive?: boolean;
    part?: MailAddressPart;
};

/** "Similar" is about a subject's shape, and the example it was written from is
 *  stored as that shape, so what the rule matches on is what it says. A header
 *  is stored by its lowercased name, and yes-or-no lowercased. */
function normalizeCondition<T extends ConditionLike>(condition: T): T {
    const next = { ...condition };
    // A value left blank is no value; a condition with none beyond its first is
    // stored as it always was.
    const more = (next.alternatives ?? []).map((value) => value.trim()).filter(Boolean);
    if (more.length > 0) next.alternatives = more;
    else delete next.alternatives;
    if (next.caseSensitive !== true || next.operator === "similar") delete next.caseSensitive;
    if (next.operator === "similar") {
        next.value = mailSubjectShape(next.value);
        if (next.alternatives) next.alternatives = next.alternatives.map(mailSubjectShape);
    }
    if (MAIL_YES_NO_FIELDS.includes(next.field) || next.field === "addressed")
        next.value = next.value.toLowerCase();
    // Whether a field is there at all compares with nothing.
    if (!mailNeedsValue(next.operator)) {
        next.value = "";
        delete next.alternatives;
        delete next.caseSensitive;
    }
    // A part means something only on a sender or a recipient.
    if (!next.part || !MAIL_ADDRESS_FIELDS.includes(next.field)) delete next.part;
    if (next.field === "header") next.header = (next.header ?? "").trim().toLowerCase();
    else delete next.header;
    return next;
}

/** Whether a condition can do what it says, with each complaint on the part of
 *  it that is wrong. */
function checkCondition(
    condition: ConditionLike,
    context: z.RefinementCtx,
    fieldKey: "field" | "kind"
): void {
    const issue = (path: string, message: string) =>
        context.addIssue({ code: "custom", path: [path], message });
    if (!mailTakesValues(condition.operator, condition.field) && condition.alternatives?.length) {
        issue("alternatives", "That comparison takes one value");
    }
    if (!mailTellsCapitals(condition.operator, condition.field) && condition.caseSensitive) {
        issue("caseSensitive", "That comparison has no capitals to tell apart");
    }
    if (mailNeedsValue(condition.operator) && !condition.value) {
        issue("value", "Say what to look for");
        return;
    }
    if (condition.operator === "similar") {
        if (condition.field !== "subject") issue(fieldKey, "Only a subject can be similar");
        else if (!condition.value) issue("value", "That subject has no fixed words to match on");
        return;
    }
    if (!mailOperatorsFor(condition.field).includes(condition.operator)) {
        issue("operator", "That comparison does not fit what it looks at");
        return;
    }
    if (condition.field === "header") {
        if (!condition.header) issue("header", "Name the header");
        else if (!MAIL_HEADER_NAME.test(condition.header))
            issue("header", "That is not a header name");
    }
    if (condition.field === "size" && !/^\d{1,12}$/.test(condition.value)) {
        issue("value", "Give a size as a whole number of bytes");
    }
    if (
        MAIL_YES_NO_FIELDS.includes(condition.field) &&
        condition.value !== "yes" &&
        condition.value !== "no"
    ) {
        issue("value", "Say yes or no");
    }
    if (
        condition.field === "addressed" &&
        !(MAIL_ADDRESSED_VALUES as readonly string[]).includes(condition.value)
    ) {
        issue("value", "Choose how it was addressed");
    }
    if (condition.field === "age" && !/^\d{1,5}$/.test(condition.value)) {
        issue("value", "Give an age as a whole number of days");
    }
    if (condition.field === "spam-score" && !/^-?\d{1,4}(\.\d{1,2})?$/.test(condition.value)) {
        issue("value", "Give a score as a number, like 5 or 4.5");
    }
    if (condition.operator === "matches") {
        const problem = mailPatternProblem(condition.value);
        if (problem === "invalid") issue("value", "That pattern is not valid");
        if (problem === "unsafe")
            issue("value", "That pattern could take too long to check. Make it simpler");
        for (const extra of condition.alternatives ?? []) {
            const also = mailPatternProblem(extra);
            if (also === "invalid") issue("alternatives", "One of those patterns is not valid");
            if (also === "unsafe")
                issue(
                    "alternatives",
                    "One of those patterns could take too long to check. Make it simpler"
                );
        }
    }
}

/** Empty only for a comparison that takes no value ("is there one"); the
 *  others are told to say what to look for by `checkCondition`. */
const conditionValue = z
    .string()
    .trim()
    .max(MAIL_FILTER_LIMITS.value, "That is longer than a condition can be");

/** The values a condition gives beside its first. Each as long as a value may
 *  be; blank ones are dropped when the condition is read. */
const conditionAlternatives = z
    .array(z.string().max(MAIL_FILTER_LIMITS.value, "That is longer than a condition can be"))
    .max(MAIL_FILTER_LIMITS.alternatives, "That is more values than one condition can hold")
    .optional();

/** One condition the way filters were written before they were automations.
 *  Still accepted from anything that writes them that way. */
export const mailRuleConditionSchema = z
    .object({
        field: mailRuleField,
        operator: mailRuleOperator,
        value: conditionValue,
        header: z.string().trim().max(76).optional(),
        alternatives: conditionAlternatives,
        caseSensitive: z.boolean().optional(),
        part: mailAddressPart.optional()
    })
    .transform(normalizeCondition)
    .superRefine((condition, context) => checkCondition(condition, context, "field"));

/** A node's id inside one filter. Generated by the editor, never typed. */
const filterNodeId = z.string().regex(/^[a-z0-9]{4,24}$/, "That filter is damaged. Open it again");

const moveAction = z.object({
    kind: z.literal("move"),
    folder: z.string().uuid("Choose a folder")
});
const labelAction = z.object({
    kind: z.literal("label"),
    label: z.string().uuid("Choose a label")
});
const starAction = z.object({ kind: z.literal("star") });
const readAction = z.object({ kind: z.literal("read") });
const archiveAction = z.object({ kind: z.literal("archive") });
const trashAction = z.object({ kind: z.literal("trash") });
const junkAction = z.object({ kind: z.literal("junk") });
const pinAction = z.object({ kind: z.literal("pin") });
const muteAction = z.object({ kind: z.literal("mute") });
const importantAction = z.object({ kind: z.literal("important") });
const neverSpamAction = z.object({ kind: z.literal("never-spam") });
const forwardAction = z.object({
    kind: z.literal("forward"),
    // Validated as an address here as well as on the form, because this is the
    // one rule action that sends mail somewhere. Whether the address is one its
    // owner has proved they read is the server's to check.
    to: z
        .string()
        .trim()
        .toLowerCase()
        .min(1, "Choose where to send it")
        .email("That is not an email address")
        .max(320)
});

export const mailRuleActionSchema = z.discriminatedUnion("kind", [
    moveAction,
    labelAction,
    starAction,
    readAction,
    archiveAction,
    trashAction,
    junkAction,
    pinAction,
    muteAction,
    importantAction,
    neverSpamAction,
    forwardAction
]);

/** The old shape of a whole filter. Read by `saveRuleAction` from callers that
 *  still send it, and converted with `mailFilterFromLegacy`. */
export const mailRuleSchema = z.object({
    name: z
        .string()
        .transform(normalizeMailName)
        .pipe(z.string().min(1, "Give the rule a name").max(80)),
    enabled: z.boolean().default(true),
    match: z.enum(["all", "any"]).default("all"),
    conditions: z.array(mailRuleConditionSchema).min(1, "Add something to match on").max(20),
    actions: z.array(mailRuleActionSchema).min(1, "Say what should happen").max(10),
    stop: z.boolean().default(false),
    /** Whether it also runs over what is already in the mailbox, once. */
    applyToExisting: z.boolean().default(false)
});

const filterMatch = z.enum(["all", "any"]);

export const mailFilterConditionSchema = z
    .object({
        id: filterNodeId,
        kind: mailRuleField,
        operator: mailRuleOperator,
        value: conditionValue,
        header: z.string().trim().max(76).optional(),
        alternatives: conditionAlternatives,
        caseSensitive: z.boolean().optional(),
        part: mailAddressPart.optional()
    })
    .transform((condition) => {
        const { field: _field, ...node } = normalizeCondition({
            ...condition,
            field: condition.kind
        });
        return node;
    })
    .superRefine((condition, context) =>
        checkCondition({ ...condition, field: condition.kind }, context, "kind")
    );

export const mailFilterGroupSchema = z.object({
    id: filterNodeId,
    match: filterMatch,
    items: z
        .array(mailFilterConditionSchema)
        .min(1, "A group needs a condition")
        .max(MAIL_FILTER_LIMITS.conditionsPerGroup, "That is more than a group can hold")
});

/** One step, with each kind's own fields - so a mistyped forward address is
 *  said under the address, not as "this step is wrong". */
export const mailFilterStepSchema = z.discriminatedUnion("kind", [
    moveAction.extend({ id: filterNodeId }),
    labelAction.extend({ id: filterNodeId }),
    starAction.extend({ id: filterNodeId }),
    readAction.extend({ id: filterNodeId }),
    archiveAction.extend({ id: filterNodeId }),
    trashAction.extend({ id: filterNodeId }),
    junkAction.extend({ id: filterNodeId }),
    pinAction.extend({ id: filterNodeId }),
    muteAction.extend({ id: filterNodeId }),
    importantAction.extend({ id: filterNodeId }),
    neverSpamAction.extend({ id: filterNodeId }),
    forwardAction.extend({ id: filterNodeId }),
    z.object({ id: filterNodeId, kind: z.literal("stop") })
]);

export const mailFilterDefinitionSchema = z
    .object({
        triggers: z
            .array(z.object({ id: filterNodeId, kind: z.literal("arrival") }))
            .length(1, "That filter is damaged. Open it again"),
        conditions: z.object({
            match: filterMatch,
            groups: z
                .array(mailFilterGroupSchema)
                .min(1, "Add something to match on")
                .max(MAIL_FILTER_LIMITS.groups, "That is more groups than one filter can hold")
        }),
        actions: z
            .array(mailFilterStepSchema)
            .min(1, "Say what should happen")
            .max(MAIL_FILTER_LIMITS.steps, "That is more steps than one filter can hold")
    })
    .superRefine((definition, context) => {
        const total = definition.conditions.groups.reduce(
            (sum, group) => sum + group.items.length,
            0
        );
        if (total > MAIL_FILTER_LIMITS.conditions) {
            context.addIssue({
                code: "custom",
                path: ["conditions"],
                message: "That is more conditions than one filter can hold"
            });
        }
        const stops = definition.actions.filter((step) => step.kind === "stop").length;
        if (stops > 1) {
            context.addIssue({
                code: "custom",
                path: ["actions"],
                message: "Stop is already in this filter"
            });
        }
        // Ids are how the editor finds a node again; two the same would make it
        // edit one while showing the other.
        const seen = new Set<string>();
        const ids = [
            ...definition.triggers.map((node) => node.id),
            ...definition.conditions.groups.flatMap((group) => [
                group.id,
                ...group.items.map((item) => item.id)
            ]),
            ...definition.actions.map((node) => node.id)
        ];
        for (const id of ids) {
            if (seen.has(id)) {
                context.addIssue({
                    code: "custom",
                    path: ["triggers"],
                    message: "That filter is damaged. Open it again"
                });
                return;
            }
            seen.add(id);
        }
    });

/** A filter as the editor saves it. */
export const mailFilterSchema = z.object({
    name: z
        .string()
        .transform(normalizeMailName)
        .pipe(
            z.string().min(1, "Give the rule a name").max(80, "Keep the name under 80 characters")
        ),
    enabled: z.boolean().default(true),
    definition: mailFilterDefinitionSchema,
    /** Whether it also runs over what is already in the inbox, once. */
    applyToExisting: z.boolean().default(false)
});

export type MailFilterInput = z.infer<typeof mailFilterSchema>;

/* -------------------------------------------------------------------------- */
/* Which mailboxes a filter applies to, and whose it is                        */
/* -------------------------------------------------------------------------- */

/** How many mailboxes one filter can name. */
export const MAIL_FILTER_SCOPE_MAILBOXES = 200;

/** How many filters one person, or one organization, can keep. Every one that
 *  applies to a mailbox is read for each message that arrives in it. */
export const MAIL_FILTER_OWNER_LIMIT = 500;

/** The steps an organization's filter may not take: they point at one
 *  person's folders or labels, or send their mail somewhere else. */
export const MAIL_FILTER_PERSONAL_STEPS = ["move", "label", "forward"] as const;

/** Every mailbox of the filter's owner, or the ones named. */
export const mailFilterScopeSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("all") }),
    z.object({
        kind: z.literal("selected"),
        mailboxes: z
            .array(z.string().uuid("Choose at least one mailbox"))
            .min(1, "Choose at least one mailbox")
            .max(MAIL_FILTER_SCOPE_MAILBOXES, "That is more mailboxes than one filter can name")
            .transform((ids) => [...new Set(ids)])
    })
]);

export type MailFilterScope = z.infer<typeof mailFilterScopeSchema>;

/** The person saving it, or an organization whose mail they run. */
export const mailFilterOwnerSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("me") }),
    z.object({ kind: z.literal("org"), orgId: z.string().uuid() })
]);

export type MailFilterOwner = z.infer<typeof mailFilterOwnerSchema>;

/**
 * A filter as the filters table saves it: the editor's filter, which mailboxes
 * it applies to, and whose it is.
 *
 * The rules between them are declared here, on the object, so the form and the
 * server refuse the same thing in the same words: a folder belongs to one
 * mailbox, so a filter that moves mail applies to exactly one; and an
 * organization's filter runs on mailboxes its people hold, so it never files
 * into their folders, labels their mail or sends it anywhere.
 */
export const mailFilterSaveSchema = z
    .object({
        filter: mailFilterSchema,
        scope: mailFilterScopeSchema,
        owner: mailFilterOwnerSchema.default({ kind: "me" })
    })
    .superRefine((input, context) => {
        const kinds = input.filter.definition.actions.map((step) => step.kind);
        if (input.owner.kind === "org") {
            if (kinds.some((kind) => (MAIL_FILTER_PERSONAL_STEPS as readonly string[]).includes(kind))) {
                context.addIssue({
                    code: "custom",
                    path: ["filter", "definition", "actions"],
                    message: "An organization's filter cannot move, label or forward mail"
                });
            }
            if (input.filter.applyToExisting) {
                context.addIssue({
                    code: "custom",
                    path: ["filter", "applyToExisting"],
                    message: "An organization's filter only runs on mail as it arrives"
                });
            }
            return;
        }
        if (kinds.includes("move") && (input.scope.kind !== "selected" || input.scope.mailboxes.length !== 1)) {
            context.addIssue({
                code: "custom",
                path: ["scope"],
                message: "A filter that moves mail to a folder applies to one mailbox"
            });
        }
    });

export type MailFilterSaveInput = z.infer<typeof mailFilterSaveSchema>;

/* -------------------------------------------------------------------------- */
/* Filters as a file: export, import, and the copy a share hands over          */
/* -------------------------------------------------------------------------- */

/** What a filters file says it is, and the version of that shape. */
export const MAIL_FILTER_FILE_FORMAT = "polaris.mail-filters";
export const MAIL_FILTER_FILE_VERSION = 1;
/** The largest filters file read, in bytes. */
export const MAIL_FILTER_FILE_BYTES = 1_000_000;

/** No control characters in a name a file brings: it ends up on an IMAP
 *  command line or in a label list. */
const CONTROL = /[\u0000-\u001f\u007f]/;

const portableFolderName = z
    .string()
    .trim()
    .min(1, "Choose a folder")
    .max(200, "That name is too long.")
    .refine((name) => !CONTROL.test(name), "That name is too long.");
const portableLabelName = z
    .string()
    .trim()
    .min(1, "Choose a label")
    .max(80, "That name is too long.")
    .refine((name) => !CONTROL.test(name), "That name is too long.");

/** One step with what it points at named rather than numbered: a folder or a
 *  label by its name, since an id means nothing in another account. */
export const mailFilterPortableStepSchema = z.discriminatedUnion("kind", [
    z.object({ id: filterNodeId, kind: z.literal("move"), folderName: portableFolderName }),
    z.object({ id: filterNodeId, kind: z.literal("label"), labelName: portableLabelName }),
    starAction.extend({ id: filterNodeId }),
    readAction.extend({ id: filterNodeId }),
    archiveAction.extend({ id: filterNodeId }),
    trashAction.extend({ id: filterNodeId }),
    junkAction.extend({ id: filterNodeId }),
    pinAction.extend({ id: filterNodeId }),
    muteAction.extend({ id: filterNodeId }),
    importantAction.extend({ id: filterNodeId }),
    neverSpamAction.extend({ id: filterNodeId }),
    forwardAction.extend({ id: filterNodeId }),
    z.object({ id: filterNodeId, kind: z.literal("stop") })
]);

export type MailFilterPortableStep = z.infer<typeof mailFilterPortableStepSchema>;

/** A filter as a file holds it. The conditions are the editor's own; only the
 *  steps differ, by naming what they point at. */
export const mailFilterPortableSchema = z.object({
    name: mailFilterSchema.shape.name,
    enabled: z.boolean().default(true),
    definition: z.object({
        triggers: z
            .array(z.object({ id: filterNodeId, kind: z.literal("arrival") }))
            .length(1, "That filter is damaged. Open it again"),
        conditions: z.object({
            match: filterMatch,
            groups: z
                .array(mailFilterGroupSchema)
                .min(1, "Add something to match on")
                .max(MAIL_FILTER_LIMITS.groups, "That is more groups than one filter can hold")
        }),
        actions: z
            .array(mailFilterPortableStepSchema)
            .min(1, "Say what should happen")
            .max(MAIL_FILTER_LIMITS.steps, "That is more steps than one filter can hold")
    })
});

export type MailFilterPortable = z.infer<typeof mailFilterPortableSchema>;

/** A filters file: what it is, which version of the shape, and the filters. */
export const mailFilterFileSchema = z.object({
    format: z.literal(MAIL_FILTER_FILE_FORMAT, {
        errorMap: () => ({ message: "That is not a Polaris filters file" })
    }),
    version: z
        .number({ invalid_type_error: "That is not a Polaris filters file" })
        .int("That is not a Polaris filters file")
        .min(1, "That is not a Polaris filters file")
        .max(MAIL_FILTER_FILE_VERSION, "That file is from a newer Polaris"),
    filters: z
        .array(mailFilterPortableSchema)
        .min(1, "That file has no filters in it")
        .max(MAIL_FILTER_LIMITS.filters, "That file has more filters than can be imported at once")
});

export type MailFilterFile = z.infer<typeof mailFilterFileSchema>;

/** What one folder or label name a file mentions becomes on import: one that
 *  exists, a new one by that name, or the step left out. */
export const mailFilterImportTargetSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("existing"), id: z.string().uuid() }),
    z.object({ kind: z.literal("create") }),
    z.object({ kind: z.literal("skip") })
]);

export type MailFilterImportTarget = z.infer<typeof mailFilterImportTargetSchema>;

/** An import, confirmed: the filters, which mailboxes they apply to, and what
 *  each folder and label name they mention becomes (by the name folded to
 *  lower case). */
export const mailFilterImportSchema = z.object({
    file: mailFilterFileSchema,
    scope: mailFilterScopeSchema,
    folders: z.record(z.string().max(200), mailFilterImportTargetSchema).default({}),
    labels: z.record(z.string().max(80), mailFilterImportTargetSchema).default({})
});

export type MailFilterImportInput = z.infer<typeof mailFilterImportSchema>;

/* -------------------------------------------------------------------------- */
/* Reading and searching                                                       */
/* -------------------------------------------------------------------------- */

export const mailSearchSchema = z.object({
    query: z.string().trim().max(500).default(""),
    accountId: z.string().uuid().nullable().default(null),
    folderId: z.string().uuid().nullable().default(null),
    labelId: z.string().uuid().nullable().default(null),
    unreadOnly: z.boolean().default(false),
    starredOnly: z.boolean().default(false),
    withAttachments: z.boolean().default(false),
    from: z.string().trim().max(320).default(""),
    to: z.string().trim().max(320).default(""),
    since: z.coerce.date().nullable().default(null),
    before: z.coerce.date().nullable().default(null),
    /** Whether to ask the mail server as well as the copy Polaris holds. Slower,
     *  and the only way to reach a message older than the sync window. */
    onServer: z.boolean().default(false),
    cursor: z.string().trim().max(200).default(""),
    limit: z.coerce.number().int().min(1).max(100).default(50)
});

export type MailSearch = z.infer<typeof mailSearchSchema>;

/** Letting one sender's images through from now on, or taking that back. */
export const mailTrustSenderSchema = z.object({
    address: mailAddress,
    trusted: z.boolean()
});

/** How remote content is treated for everybody's mail on this account. */
export const mailRemoteContentMode = z.enum(["block", "trusted", "always"]);

export const mailPrivacySchema = z.object({
    remoteContent: mailRemoteContentMode.default("always"),
    /** Whether a message's trackers are named above it rather than only counted. */
    nameTrackers: z.boolean().default(true),
    /** Whether a read receipt anybody asks for is ever answered. Off, and there
     *  is no per-message override: a client that sometimes answers them is a
     *  client that has told the sender their address is live. */
    answerReceipts: z.boolean().default(false),
    /** Whether links are stripped of the parameters that identify the reader. */
    cleanLinks: z.boolean().default(true),
    /** How long a verification code or a sign-in link is kept before Polaris
     *  throws it away, in minutes. Zero is off, and off is the default. Capped
     *  at a week: past that it is not a code being cleared up, it is a rule
     *  somebody should have written. */
    securityKeepMinutes: z.coerce.number().int().min(0).max(10080).default(0)
});

export type MailPrivacy = z.infer<typeof mailPrivacySchema>;

/**
 * The next page of a list, as the scroll asks for it.
 *
 * The narrowing comes from the screen rather than being reconstructed from a
 * path: there are seven lists and each is a different question. Validated here
 * all the same, because it arrives over the wire like anything else - and
 * whatever it says, the list resolves the mailboxes from the reader, so the
 * worst a rewritten one can ask for is a different folder of their own.
 */
export const mailPageSchema = z.object({
    accountId: z.string().trim().max(64).nullable().default(null),
    folderId: z.string().trim().max(64).nullable().default(null),
    role: z
        .enum(["inbox", "archive", "sent", "drafts", "trash", "junk", "none"])
        .nullable()
        .default(null),
    labelId: z.string().trim().max(64).nullable().default(null),
    unreadOnly: z.boolean().default(false),
    readOnly: z.boolean().default(false),
    starredOnly: z.boolean().default(false),
    importantOnly: z.boolean().default(false),
    snoozedOnly: z.boolean().default(false),
    withAttachments: z.boolean().default(false),
    category: z.string().trim().max(32).default(""),
    query: z.string().trim().max(500).default(""),
    /** Which way round the list is read. An order nobody defined falls back to
     *  the ordinary one rather than refusing the page. */
    sort: z.enum(MAIL_SORTS).default(DEFAULT_MAIL_SORT),
    /** Where the page already on screen ended, in whatever shape that order
     *  pages by - a moment for the two by date, a size and a row for the two by
     *  size. */
    cursor: z.string().trim().max(80).default("")
});

export type MailPage = z.infer<typeof mailPageSchema>;

/** Attaching a file that is already on one of this reader's storages. The path
 *  is checked again on the server by the same guard the Drive screen uses. */
export const mailAttachFromDriveSchema = z.object({
    connectionId: z.string().trim().min(1).max(128),
    path: z.string().trim().max(4096)
});

/** Attaching a file at an address. Only the shape is checked here; whether it is
 *  an address this server may reach at all is decided by the fetch guard. */
export const mailAttachFromAddressSchema = z.object({
    url: z.string().trim().url().max(2048)
});

/**
 * A message template: a name for the menu, and the subject and body it puts into
 * the composer.
 *
 * A body is the only thing a template has to carry - a subject is optional,
 * because most templates are a paragraph dropped into a reply that already has
 * one. The ceiling is a letter's, not a newsletter's: a template is text
 * somebody inserts while writing, and a megabyte of it is a mistake.
 */
export const mailTemplateSchema = z.object({
    name: z
        .string()
        .transform(normalizeMailName)
        .pipe(z.string().min(1, "Give it a name").max(80, "Keep the name under 80 characters")),
    subject: z.string().transform(normalizeMailName).pipe(z.string().max(500)).default(""),
    body: z
        .string()
        .max(50_000, "That is longer than a template can be")
        .refine((value) => value.trim().length > 0, { message: "Write what the template says" }),
    /** Offered only while writing from this mailbox. Null is every mailbox. */
    accountId: z.string().uuid().nullable().default(null)
});

export type MailTemplateInput = z.infer<typeof mailTemplateSchema>;

/** A draft named from the screen. Whose it is, is decided in the query. */
export const mailDraftIdSchema = z.string().uuid();

/** Carrying the files of a message being forwarded onto the forward. Whose the
 *  message is, is decided on the server inside the query that finds it. */
export const mailAttachFromMessageSchema = z.object({
    messageId: z.string().uuid()
});

/** Refusing a sender. `junk` teaches the provider as well as filing the message,
 *  which is either what somebody wanted or more than they asked for - so it is
 *  chosen rather than assumed. */
export const mailBlockSenderSchema = z.object({
    address: mailAddress,
    as: z.enum(["trash", "junk"]).default("trash")
});

/** An archive being read into a mailbox: which mailbox, which folder, and the
 *  upload holding it. Every id is resolved against its owner afterwards - this
 *  only says the request is shaped like one. */
export const mailImportSchema = z.object({
    accountId: z.string().uuid(),
    folderId: z.string().uuid(),
    uploadId: z.string().uuid()
});

/** Where the next slice starts. Coerced and floored, because a batch that
 *  started at `NaN` appended nothing and reported that it was finished. */
export const mailImportFromSchema = z.coerce.number().int().min(0).default(0);

/** What an export covers: one mailbox, and one of its folders or all of them. */
export const mailExportScopeSchema = z.object({
    accountId: z.string().uuid(),
    folderId: z.string().uuid().nullable().default(null)
});
