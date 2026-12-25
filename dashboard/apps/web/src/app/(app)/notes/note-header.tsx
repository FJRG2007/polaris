"use client";

/**
 * The top of an open note: its cover, its icon and its title, written in place.
 *
 * The page looks like the page, not like a form about it. The title is the
 * largest text on screen and edits where it is drawn; the icon and the cover
 * are offered on hover above it, and once set they are pressed to change.
 */

import { useState } from "react";
import * as core from "@polaris/core";
import { ImageIcon, Smile, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { cn, Input, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";

/** Each cover, drawn from the design tokens so it reads in every theme. */
export const COVER_CLASS: Record<core.NoteCover, string> = {
    dawn: "bg-gradient-to-r from-warning-soft via-danger-soft to-primary/20",
    ocean: "bg-gradient-to-r from-primary/30 via-primary/10 to-success-soft",
    forest: "bg-gradient-to-br from-success-soft via-success-soft to-primary/10",
    ember: "bg-gradient-to-r from-danger-soft via-warning-soft to-warning-soft",
    slate: "bg-gradient-to-r from-muted via-border to-muted",
    violet: "bg-gradient-to-r from-primary/40 via-primary/15 to-danger-soft"
};

export function isCover(value: string | null | undefined): value is core.NoteCover {
    return typeof value === "string" && (core.NOTE_COVERS as readonly string[]).includes(value);
}

/**
 * The icons offered at a glance, as code points so the source stays plain
 * text. Anything else can be typed or pasted into the field under them.
 */
const SUGGESTED_ICONS = [
    0x1f4dd, 0x1f4d3, 0x1f4d6, 0x1f4c5, 0x1f4cc, 0x1f4a1, 0x2705, 0x1f3af, 0x1f680, 0x1f527, 0x1f41b, 0x1f4ca,
    0x1f4c8, 0x1f4b0, 0x1f3e0, 0x1f30d, 0x2708, 0x1f3b5, 0x1f3ae, 0x1f4f7, 0x1f9e0, 0x2764, 0x2b50, 0x1f525,
    0x1f512, 0x1f4e6, 0x1f9ea, 0x1f4bb, 0x1f4de, 0x1f465, 0x1f37d, 0x1f331
].map((point) => String.fromCodePoint(point));

export function NoteHeader({
    title,
    icon,
    cover,
    readOnly,
    onTitle,
    onIcon,
    onCover,
    onTitleEnter
}: {
    title: string;
    icon: string | null;
    cover: string | null;
    readOnly: boolean;
    onTitle: (title: string) => void;
    /** Absent where the reader may change the text and nothing else. */
    onIcon?: (icon: string | null) => void;
    onCover?: (cover: core.NoteCover | null) => void;
    /** Enter in the title: the writer is done with it and goes on to the text. */
    onTitleEnter?: () => void;
}) {
    const t = useTranslations("notes");
    const drawnCover = isCover(cover) ? cover : null;
    const decorates = !readOnly && onIcon !== undefined && onCover !== undefined;
    const setIcon = (value: string | null) => onIcon?.(value);
    const setCover = (value: core.NoteCover | null) => onCover?.(value);

    return (
        <div className="group/header flex flex-col">
            {drawnCover && (
                <div className={cn("relative -mx-1 mb-3 h-28 rounded-lg sm:h-36", COVER_CLASS[drawnCover])}>
                    {decorates && (
                        <div className="absolute end-2 bottom-2 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/header:opacity-100">
                            <CoverPicker current={drawnCover} onCover={setCover}>
                                <span className="rounded-md bg-background/80 px-2 py-1 text-xs font-medium backdrop-blur">
                                    {t("header.changeCover")}
                                </span>
                            </CoverPicker>
                            <button
                                type="button"
                                onClick={() => setCover(null)}
                                className="rounded-md bg-background/80 px-2 py-1 text-xs font-medium backdrop-blur"
                            >
                                {t("header.removeCover")}
                            </button>
                        </div>
                    )}
                </div>
            )}

            {icon && (
                <IconPicker icon={icon} onIcon={setIcon} disabled={!decorates}>
                    <span
                        className={cn(
                            "mb-1 flex size-14 items-center justify-center rounded-lg text-5xl leading-none",
                            decorates && "transition-colors hover:bg-muted",
                            drawnCover && "-mt-10"
                        )}
                    >
                        {icon}
                    </span>
                </IconPicker>
            )}

            {decorates && (!icon || !drawnCover) && (
                <div className="flex h-7 items-center gap-1 text-xs text-muted-foreground opacity-0 transition-opacity focus-within:opacity-100 group-hover/header:opacity-100">
                    {!icon && (
                        <IconPicker icon={null} onIcon={setIcon}>
                            <span className="flex items-center gap-1 rounded px-1.5 py-1 transition-colors hover:bg-muted hover:text-foreground">
                                <Smile className="size-3.5" aria-hidden />
                                {t("header.addIcon")}
                            </span>
                        </IconPicker>
                    )}
                    {!drawnCover && (
                        <CoverPicker current={null} onCover={setCover}>
                            <span className="flex items-center gap-1 rounded px-1.5 py-1 transition-colors hover:bg-muted hover:text-foreground">
                                <ImageIcon className="size-3.5" aria-hidden />
                                {t("header.addCover")}
                            </span>
                        </CoverPicker>
                    )}
                </div>
            )}

            <Input
                value={title}
                aria-label={t("view.titleLabel")}
                placeholder={t("tree.untitled")}
                onChange={(event) => onTitle(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        onTitleEnter?.();
                    }
                }}
                readOnly={readOnly}
                bare
                className="h-auto w-full min-w-0 py-1 text-3xl font-bold tracking-tight sm:text-4xl"
            />
        </div>
    );
}

function IconPicker({
    icon,
    onIcon,
    disabled = false,
    children
}: {
    icon: string | null;
    onIcon: (icon: string | null) => void;
    disabled?: boolean;
    children: React.ReactNode;
}) {
    const t = useTranslations("notes");
    const [open, setOpen] = useState(false);
    const [typed, setTyped] = useState("");
    const pick = (value: string | null) => {
        onIcon(value);
        setOpen(false);
        setTyped("");
    };
    if (disabled) return <>{children}</>;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button type="button" aria-label={icon ? t("header.changeIcon") : t("header.addIcon")} className="w-fit">
                    {children}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-2">
                <div className="grid grid-cols-8 gap-1">
                    {SUGGESTED_ICONS.map((choice) => (
                        <button
                            key={choice}
                            type="button"
                            onClick={() => pick(choice)}
                            className={cn(
                                "flex size-8 items-center justify-center rounded text-lg transition-colors hover:bg-muted",
                                choice === icon && "bg-muted"
                            )}
                        >
                            {choice}
                        </button>
                    ))}
                </div>
                <form
                    className="mt-2 flex items-center gap-1"
                    onSubmit={(event) => {
                        event.preventDefault();
                        // One character as a reader sees it, however many code points it takes.
                        const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(typed.trim());
                        const value = [...segments][0]?.segment ?? "";
                        if (value && value.length <= 8) pick(value);
                    }}
                >
                    <Input
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        placeholder={t("header.typeIcon")}
                        aria-label={t("header.typeIcon")}
                        maxLength={8}
                        className="h-8 flex-1 text-sm"
                    />
                    {icon && (
                        <button
                            type="button"
                            onClick={() => pick(null)}
                            className="flex h-8 items-center gap-1 rounded px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                            <X className="size-3.5" aria-hidden />
                            {t("header.removeIcon")}
                        </button>
                    )}
                </form>
            </PopoverContent>
        </Popover>
    );
}

function CoverPicker({
    current,
    onCover,
    children
}: {
    current: core.NoteCover | null;
    onCover: (cover: core.NoteCover | null) => void;
    children: React.ReactNode;
}) {
    const t = useTranslations("notes");
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button type="button" aria-label={current ? t("header.changeCover") : t("header.addCover")}>
                    {children}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 p-2">
                <div className="grid grid-cols-3 gap-2">
                    {core.NOTE_COVERS.map((choice) => (
                        <button
                            key={choice}
                            type="button"
                            aria-label={t(`header.covers.${choice}`)}
                            title={t(`header.covers.${choice}`)}
                            onClick={() => {
                                onCover(choice);
                                setOpen(false);
                            }}
                            className={cn(
                                "h-12 rounded-md ring-offset-2 ring-offset-background transition-shadow hover:ring-2 hover:ring-border-strong",
                                COVER_CLASS[choice],
                                choice === current && "ring-2 ring-primary"
                            )}
                        />
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    );
}
