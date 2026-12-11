/**
 * An iCalendar (RFC 5545) feed of what is scheduled: one all-day event per
 * charge or payment. Text is escaped, lines end in CRLF and are folded at 75
 * octets, so any calendar that subscribes to the address reads it.
 * Client-safe.
 */

export interface CalendarEvent {
    /** Stable across refreshes, so a calendar updates an event instead of adding it again. */
    readonly uid: string;
    readonly date: string;
    readonly summary: string;
    readonly description?: string;
}

/** Text as an iCalendar TEXT value: backslash, semicolon, comma and line breaks escaped. */
export function icsText(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

/** One content line folded at 75 octets of UTF-8, never inside a character. */
export function foldLine(line: string): string {
    const encoder = new TextEncoder();
    const out: string[] = [];
    let current = "";
    let size = 0;
    for (const char of line) {
        const bytes = encoder.encode(char).length;
        const limit = out.length === 0 ? 75 : 74;
        if (size + bytes > limit) {
            out.push(current);
            current = "";
            size = 0;
        }
        current += char;
        size += bytes;
    }
    out.push(current);
    return out.join("\r\n ");
}

const compact = (date: string) => date.replace(/-/g, "");

export function buildIcs(name: string, events: readonly CalendarEvent[], stamp: Date): string {
    const dtstamp = stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Polaris//Finance//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT6H"];
    for (const event of events) {
        const next = new Date(Date.parse(`${event.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        lines.push(
            "BEGIN:VEVENT",
            `UID:${icsText(event.uid)}`,
            `DTSTAMP:${dtstamp}`,
            `DTSTART;VALUE=DATE:${compact(event.date)}`,
            `DTEND;VALUE=DATE:${compact(next)}`,
            `SUMMARY:${icsText(event.summary)}`,
            ...(event.description ? [`DESCRIPTION:${icsText(event.description)}`] : []),
            "TRANSP:TRANSPARENT",
            "END:VEVENT"
        );
    }
    lines.push("END:VCALENDAR");
    return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
