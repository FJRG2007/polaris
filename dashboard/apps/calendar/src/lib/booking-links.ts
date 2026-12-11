/**
 * The small pieces of a booking page that travel in addresses and text: the
 * prefill a link carries (`?name=&email=&a1=`, Calendly's own parameters), the
 * details a redirect after booking is handed, the snippets that embed a page on
 * another site, the placeholders of a follow-up email, the lengths a page
 * offers, and which host of a round-robin page takes the next booking.
 *
 * Pure: shared by screens and server.
 */

import {
    CHECKED,
    LISTED_KINDS,
    MULTI_SEPARATOR,
    normalizeAddress,
    normalizePersonName,
    type BookingQuestion
} from "./scheduling-schemas";

type Query = Readonly<Record<string, string | string[] | undefined>>;

function first(query: Query, key: string): string | null {
    const value = query[key];
    const one = Array.isArray(value) ? value[0] : value;
    return typeof one === "string" ? one : null;
}

/** What a booking link fills in before the visitor types anything. */
export interface BookingPrefill {
    readonly name: string;
    readonly email: string;
    /** Answers by question id; only values the question would accept. */
    readonly answers: Readonly<Record<string, string>>;
}

/** Questions a link may answer, `a1` to `a10`, in the page's order. */
const MAX_PREFILLED = 10;

/**
 * Read the prefill a booking link carries, Calendly's way: `name` (or
 * `first_name` and `last_name`), `email`, and `a1`..`a10` for the page's
 * questions in order. A value a question would refuse - an option the list
 * does not offer - is left out rather than shown and then refused.
 */
export function prefillOf(query: Query, questions: readonly BookingQuestion[]): BookingPrefill {
    const full = first(query, "name");
    const parts = [first(query, "first_name"), first(query, "last_name")].filter(
        (part): part is string => Boolean(part && part.trim())
    );
    const name = normalizePersonName((full ?? parts.join(" ")).slice(0, 120));
    const rawEmail = normalizeAddress((first(query, "email") ?? "").slice(0, 320));
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : "";
    const answers: Record<string, string> = {};
    questions.slice(0, MAX_PREFILLED).forEach((question, index) => {
        const raw = first(query, `a${index + 1}`);
        if (raw === null) return;
        const value = raw.trim().slice(0, question.kind === "long" ? 4000 : 500);
        if (!value) return;
        if (question.kind === "multi") {
            const picked = value
                .split(/[\n,]/)
                .map((option) => option.trim())
                .filter((option) => question.options.includes(option));
            if (picked.length > 0) answers[question.id] = picked.join(MULTI_SEPARATOR);
            return;
        }
        if (LISTED_KINDS.includes(question.kind)) {
            if (question.options.includes(value)) answers[question.id] = value;
            return;
        }
        if (question.kind === "checkbox") {
            if (["yes", "true", "1", CHECKED].includes(value.toLowerCase()))
                answers[question.id] = CHECKED;
            return;
        }
        answers[question.id] = value;
    });
    return { name, email, answers };
}

/** The query a booking link carries for a prefill, the inverse of `prefillOf`. */
export function prefillQuery(
    prefill: { name?: string; email?: string },
    questions: readonly BookingQuestion[],
    answers: Readonly<Record<string, string>>
): string {
    const params = new URLSearchParams();
    if (prefill.name) params.set("name", prefill.name);
    if (prefill.email) params.set("email", prefill.email);
    questions.slice(0, MAX_PREFILLED).forEach((question, index) => {
        const value = answers[question.id];
        if (value) params.set(`a${index + 1}`, value);
    });
    const text = params.toString();
    return text ? `?${text}` : "";
}

/** What a redirect after booking is told, when the page passes details. */
export interface RedirectDetails {
    readonly eventName: string;
    readonly start: string;
    readonly end: string;
    readonly inviteeName: string;
    readonly inviteeEmail: string;
    readonly assignedTo: string;
    /** Answers in the page's question order; "" for a question left blank. */
    readonly answers: readonly string[];
}

/**
 * The redirect address with the booking's details added, under the names
 * Calendly uses (`event_type_name`, `event_start_time`, `invitee_full_name`,
 * `answer_1`...), so a thank-you page written for one reads the other. What
 * the address already carries is kept.
 */
export function redirectWithDetails(address: string, details: RedirectDetails): string {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return address;
    }
    if (url.protocol !== "https:") return address;
    const set = (key: string, value: string) => {
        if (value) url.searchParams.set(key, value);
    };
    set("event_type_name", details.eventName);
    set("event_start_time", details.start);
    set("event_end_time", details.end);
    set("assigned_to", details.assignedTo);
    set("invitee_full_name", details.inviteeName);
    set("invitee_email", details.inviteeEmail);
    details.answers.forEach((answer, index) => set(`answer_${index + 1}`, answer));
    return url.toString();
}

function escapeAttribute(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

/** The address of a page's frameable copy: `/cal/embed/book/<slug>`. */
export function embedUrl(base: string, slug: string): string {
    return `${base.replace(/\/+$/, "")}/cal/embed/book/${encodeURIComponent(slug)}`;
}

/**
 * The two snippets a page's owner pastes into their own site: an inline frame,
 * and a button that opens the page over the site in a frame of its own. Plain
 * HTML with nothing loaded from Polaris but the page itself; every value is
 * escaped for the attribute it sits in.
 */
export function embedSnippets(
    base: string,
    slug: string,
    title: string,
    buttonLabel: string
): { inline: string; popup: string } {
    const src = escapeAttribute(embedUrl(base, slug));
    const name = escapeAttribute(title);
    const inline = `<iframe src="${src}" title="${name}" loading="lazy" style="width:100%;min-width:320px;height:760px;border:0"></iframe>`;
    // The address and title reach the script as data attributes, never as code.
    const script = [
        "var b=this,d=document.createElement('div'),f=document.createElement('iframe');",
        "d.style.cssText='position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.55)';",
        "d.addEventListener('click',function(e){if(e.target===d)d.remove()});",
        "document.addEventListener('keydown',function k(e){if(e.key==='Escape'){d.remove();document.removeEventListener('keydown',k)}});",
        "f.src=b.dataset.src;f.title=b.dataset.title;",
        "f.style.cssText='width:100%;max-width:1000px;height:100%;max-height:760px;border:0;border-radius:8px;background:#fff';",
        "d.appendChild(f);document.body.appendChild(d)"
    ].join("");
    const popup = `<button type="button" data-src="${src}" data-title="${name}" onclick="${escapeAttribute(script)}">${escapeAttribute(buttonLabel)}</button>`;
    return { inline, popup };
}

/** The placeholders a follow-up email may use. */
export const TEMPLATE_FIELDS = [
    "invitee_name",
    "event_name",
    "event_date",
    "event_time",
    "host_name"
] as const;

export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

/** Fill `{{field}}` placeholders; one that is not a field is left as written. */
export function fillTemplate(text: string, values: Readonly<Record<TemplateField, string>>): string {
    return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, key: string) =>
        (TEMPLATE_FIELDS as readonly string[]).includes(key)
            ? values[key as TemplateField]
            : whole
    );
}

/** Every length a page offers, shortest first: its own and the extra ones. */
export function durationsOf(page: {
    durationMinutes: number;
    rules: { durationOptions: readonly number[] };
}): number[] {
    return [...new Set([page.durationMinutes, ...page.rules.durationOptions])].sort(
        (a, b) => a - b
    );
}

/**
 * The host a round-robin booking goes to among the ones free for it: the one
 * with the fewest bookings on the page, then the one booked longest ago, then
 * the order the page lists them in - Calendly's "equal distribution".
 */
export function pickHost(
    free: readonly string[],
    load: ReadonlyMap<string, { count: number; last: number }>
): string | null {
    let best: string | null = null;
    for (const id of free) {
        if (best === null) {
            best = id;
            continue;
        }
        const a = load.get(id) ?? { count: 0, last: 0 };
        const b = load.get(best) ?? { count: 0, last: 0 };
        if (a.count < b.count || (a.count === b.count && a.last < b.last)) best = id;
    }
    return best;
}
