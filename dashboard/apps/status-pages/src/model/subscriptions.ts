/**
 * Following a status page: what a visitor may sign up with, who a notice is
 * for, and the words it goes out as. Pure.
 */

import { z } from "zod";

/** What a visitor types an address or a URL for. `user` is an account here. */
export const PUBLIC_CHANNELS = ["email", "webhook", "slack", "discord"] as const;
export type PublicChannel = (typeof PUBLIC_CHANNELS)[number];

const componentIds = z.array(z.string().uuid()).max(100).default([]);

const email = z.string().trim().toLowerCase().max(254).email();

const httpsUrl = z
    .string()
    .trim()
    .max(2000)
    .url()
    .refine((value) => value.toLowerCase().startsWith("https://"), { message: "https" });

/** Hosts a Slack or Discord incoming webhook lives on. */
const HOOK_HOSTS: Readonly<Record<"slack" | "discord", readonly string[]>> = {
    slack: ["hooks.slack.com"],
    discord: ["discord.com", "discordapp.com"]
};

/** The stored form of a destination, or null when the channel cannot take it. */
export function normalizeDestination(channel: PublicChannel, value: string): string | null {
    if (channel === "email") {
        const parsed = email.safeParse(value);
        return parsed.success ? parsed.data : null;
    }
    const parsed = httpsUrl.safeParse(value);
    if (!parsed.success) return null;
    const url = new URL(parsed.data);
    if (channel !== "webhook" && !HOOK_HOSTS[channel].includes(url.hostname)) return null;
    url.hash = "";
    return url.href;
}

export const subscribeInput = z
    .object({
        slug: z.string().max(60),
        channel: z.enum(PUBLIC_CHANNELS),
        destination: z.string().max(2000),
        componentIds
    })
    .transform((value, context) => {
        const destination = normalizeDestination(value.channel, value.destination);
        if (destination === null) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["destination"],
                message: "destination"
            });
            return z.NEVER;
        }
        return { ...value, destination };
    });

export const tokenInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) });

export const preferencesInput = tokenInput.extend({ componentIds });

export const followInput = z.object({ slug: z.string().max(60), follow: z.boolean() });

/** Whether a subscriber hears a notice: the whole page, or a component it names.
 *  A notice naming no component is about the page, so everybody hears it. */
export function wants(subscribed: readonly string[], affected: readonly string[]): boolean {
    if (subscribed.length === 0 || affected.length === 0) return true;
    return affected.some((id) => subscribed.includes(id));
}

export interface NoticeText {
    readonly page: string;
    readonly title: string;
    /** The state's words, already translated. */
    readonly state: string;
    readonly body: string;
    readonly components: readonly string[];
    readonly url: string;
}

export function noticeSubject(notice: NoticeText): string {
    return `[${notice.page}] ${notice.state}: ${notice.title}`.replace(/[\r\n]+/g, " ");
}

/** The plain-text body shared by every channel. */
export function noticeBody(notice: NoticeText, affects: string): string {
    return [
        noticeSubject(notice),
        notice.components.length ? `${affects}: ${notice.components.join(", ")}` : "",
        notice.body,
        notice.url
    ]
        .filter(Boolean)
        .join("\n\n");
}

/** What a webhook is posted: Slack and Discord read their own shape, any other
 *  receiver gets the fields. */
export function webhookPayload(
    channel: "webhook" | "slack" | "discord",
    text: string,
    fields: Readonly<Record<string, unknown>>
): Record<string, unknown> {
    if (channel === "slack") {
        // Slack reads <...> as markup, so what people typed is escaped.
        return { text: text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") };
    }
    if (channel === "discord") {
        // Nothing typed into an incident may ping a whole server.
        return { content: text.slice(0, 2000), allowed_mentions: { parse: [] } };
    }
    return { ...fields };
}
