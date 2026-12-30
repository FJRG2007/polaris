"use client";

/**
 * How a visitor follows a page: by address or webhook, from their Polaris
 * account, or with a feed reader.
 */

import { Rss } from "lucide-react";
import { unwrap, useStatusT } from "./i18n";
import { useState, type FormEvent } from "react";
import { Button, Input, Select } from "@polaris/ui";
import { ComponentChoice } from "./component-choice";
import { followAction, subscribeAction } from "../actions/public";
import { PUBLIC_CHANNELS, subscribeInput, type PublicChannel } from "../model/subscriptions";

export function Subscribe({
    slug,
    components,
    email,
    signedIn,
    following
}: {
    slug: string;
    components: readonly { id: string; name: string }[];
    /** Whether this Polaris can send mail. */
    email: boolean;
    signedIn: boolean;
    following: boolean;
}) {
    const t = useStatusT();
    const channels = PUBLIC_CHANNELS.filter((channel) => email || channel !== "email");
    const [open, setOpen] = useState(false);
    const [channel, setChannel] = useState<PublicChannel>(channels[0] ?? "webhook");
    const [destination, setDestination] = useState("");
    const [selected, setSelected] = useState<string[]>([]);
    const [followed, setFollowed] = useState(following);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
    const payload = { slug, channel, destination, componentIds: selected };
    const valid = subscribeInput.safeParse(payload).success;

    async function send(event: FormEvent) {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        setNote(null);
        try {
            await unwrap(() => subscribeAction(payload), t("errors.generic"));
            setNote({ ok: true, text: t("subscribe.sent") });
            setDestination("");
        } catch (caught) {
            setNote({ ok: false, text: (caught as Error).message });
        }
        setBusy(false);
    }

    async function toggle() {
        const next = !followed;
        setFollowed(next);
        setNote(null);
        try {
            await unwrap(() => followAction({ slug, follow: next }), t("errors.generic"));
        } catch (caught) {
            setFollowed(!next);
            setNote({ ok: false, text: (caught as Error).message });
        }
    }

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => setOpen(!open)} aria-expanded={open}>
                    {t("subscribe.open")}
                </Button>
                {signedIn ? (
                    <Button variant="outline" onClick={toggle} aria-pressed={followed}>
                        {followed ? t("subscribe.following") : t("subscribe.follow")}
                    </Button>
                ) : null}
                {(["rss", "atom"] as const).map((format) => (
                    <a
                        key={format}
                        href={`/api/status-pages/feed/${slug}/${format}`}
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                        <Rss aria-hidden className="size-3.5 shrink-0" />
                        {format === "rss" ? "RSS" : "Atom"}
                    </a>
                ))}
            </div>
            {open ? (
                <form
                    onSubmit={send}
                    className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
                >
                    <div className="flex flex-wrap gap-2">
                        <div className="w-40 shrink-0">
                            <Select
                                value={channel}
                                aria-label={t("subscribe.channel")}
                                onValueChange={(value) => setChannel(value as PublicChannel)}
                                options={channels.map((value) => ({
                                    value,
                                    label: t(`subscribe.channels.${value}`)
                                }))}
                            />
                        </div>
                        <Input
                            className="min-w-0 flex-1 basis-56"
                            type={channel === "email" ? "email" : "url"}
                            aria-label={t(`subscribe.channels.${channel}`)}
                            placeholder={channel === "email" ? "name@example.com" : "https://"}
                            value={destination}
                            maxLength={2000}
                            onChange={(event) => setDestination(event.target.value)}
                        />
                        <Button type="submit" disabled={!valid || busy}>
                            {t("subscribe.submit")}
                        </Button>
                    </div>
                    <ComponentChoice
                        components={components}
                        selected={selected}
                        onChange={setSelected}
                    />
                </form>
            ) : null}
            {note ? (
                <p
                    role="status"
                    className={note.ok ? "text-xs text-success" : "text-xs text-danger"}
                >
                    {note.text}
                </p>
            ) : null}
        </div>
    );
}
