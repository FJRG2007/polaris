"use client";

/**
 * Polar on the thing a screen shows: one button for every app's header. It
 * opens a field to ask anything about that thing and the asks that make sense
 * for it (`lib/polar/screen-asks.ts`), and hands the question to the side panel
 * together with the record, so nobody has to say which server they mean.
 *
 * Not drawn where Polar is not for this account, nor outside the shell.
 */

import {
    Activity,
    Archive,
    BookOpen,
    Bug,
    Download,
    Globe,
    HardDrive,
    Megaphone,
    Pencil,
    Rocket,
    RotateCw,
    Wand2,
    type LucideIcon
} from "lucide-react";
import { useState } from "react";
import * as screenAsks from "@/lib/polar/screen-asks";
import { PolarPrompt } from "@/components/polar/polar-prompt";
import { usePolarReach } from "@/components/polar/polar-reach";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AppLogo, Button, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";

/** The most one of these may say: the composer takes 2000 characters. */
const WORDS_MAX = 1500;

const ICONS: Readonly<Record<string, LucideIcon>> = {
    status: Activity,
    problems: Bug,
    fix: Bug,
    backup: Archive,
    restart: RotateCw,
    announce: Megaphone,
    explain: BookOpen,
    improve: Wand2,
    change: Pencil,
    deploy: Rocket,
    domain: Globe,
    space: HardDrive,
    updates: Download
};

export interface PolarSubject {
    readonly kind: string;
    readonly id: string;
    readonly name: string;
}

export function PolarHere({
    about,
    prepare,
    canManage = true,
    disabled = false
}: {
    about: PolarSubject;
    /** Run before asking (saving what is unsaved); false stops the request. */
    prepare?: () => Promise<boolean>;
    /** Whether this person may change it, so nothing is offered that would be refused. */
    canManage?: boolean;
    disabled?: boolean;
}) {
    const t = useTranslations("polar");
    const polar = usePolarReach();
    const [open, setOpen] = useState(false);
    const [words, setWords] = useState("");
    const [sending, setSending] = useState(false);
    if (!polar?.allowed) return null;

    const group = screenAsks.askGroupOf(about.kind);
    const hint = t("here.placeholder", { name: about.name });
    const ask = async (draft: string, send: boolean) => {
        if (sending) return;
        setSending(true);
        try {
            if (prepare && !(await prepare())) return;
            polar.askAbout({ record: about }, draft, send);
            setWords("");
            setOpen(false);
        } finally {
            setSending(false);
        }
    };

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={disabled}
                    data-polar-here
                >
                    <AppLogo appId="polar" size={16} />
                    {t("here.open")}
                </Button>
            </PopoverTrigger>
            <PopoverContent
                align="end"
                className="flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 p-2"
                // Asking moves the focus to the chat; the button must not take it back.
                onCloseAutoFocus={(event) => event.preventDefault()}
            >
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        const typed = words.trim();
                        if (typed) void ask(typed, true);
                    }}
                >
                    <PolarPrompt
                        autoFocus
                        value={words}
                        label={hint}
                        sendLabel={t("here.send")}
                        placeholder={hint}
                        sending={sending}
                        maxLength={WORDS_MAX}
                        onChange={setWords}
                    />
                </form>
                {group ? (
                    <ul className="flex flex-col">
                        {screenAsks.asksFor(about.kind, canManage).map((entry) => {
                            const Icon = ICONS[entry.key] ?? Activity;
                            const text = (part: "label" | "draft") =>
                                t(`here.asks.${group}.${entry.key}.${part}` as "here.open", {
                                    name: about.name
                                });
                            return (
                                <li key={entry.key}>
                                    <button
                                        type="button"
                                        disabled={sending}
                                        onClick={() => void ask(text("draft"), entry.send)}
                                        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                                    >
                                        <Icon
                                            className="size-4 shrink-0 text-muted-foreground"
                                            aria-hidden="true"
                                        />
                                        <span className="min-w-0 truncate">{text("label")}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                ) : null}
            </PopoverContent>
        </Popover>
    );
}
