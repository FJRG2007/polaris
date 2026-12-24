"use client";

/**
 * A row of recipients.
 *
 * Addresses become chips as soon as they are finished, so what has been entered
 * is countable at a glance rather than a comma-separated line somebody has to
 * read. Finished means a comma, a semicolon, Enter, Tab, or the field losing
 * focus - all five, because everybody has learned a different one.
 *
 * Suggestions come from what the mailboxes have actually corresponded with,
 * ranked so the person written to daily is first - see `contact-suggestions`,
 * which the search panel's address fields share.
 *
 * The address is validated as it is entered rather than at send time. A field
 * that has not been filled in is incomplete, not wrong, so an empty one says
 * nothing; only something typed that cannot be an address is marked.
 */

import * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AlertTriangle, Copy, Pencil, Trash2, X } from "lucide-react";
import { ContactSuggestionList, useContactSuggestions } from "./contact-suggestions";
import { useMemo, useRef, useState } from "react";
import {
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    useCopied,
    useToast
} from "@polaris/ui";

export function RecipientField({
    label,
    value,
    onChange,
    autoFocus
}: {
    label: string;
    value: core.MailAddress[];
    onChange: (next: core.MailAddress[]) => void;
    autoFocus?: boolean;
}) {
    const t = useTranslations("mailCompose");
    const [typed, setTyped] = useState("");
    const box = useRef<HTMLInputElement | null>(null);
    const chips = useRef<HTMLDivElement | null>(null);
    const held = useMemo(() => value.map((entry) => entry.address), [value]);
    const offered = useContactSuggestions(typed, held);
    const { suggestions, highlight } = offered;

    /**
     * Whether the writer has left the field with something in it that is not an
     * address. Not while they type: "ana" is the start of a search for Ana, and
     * saying it is not an address while her suggestions are on screen is
     * calling the question wrong before it is asked.
     */
    const [left, setLeft] = useState(false);
    const invalid = useMemo(
        () => left && typed.trim().length > 0 && !looksLikeAddress(typed),
        [left, typed]
    );

    /** The chip last turned back into text, so finishing it again keeps its name. */
    const editedName = useRef<{ address: string; name: string; rest: string } | null>(null);

    function commit(typedEntry: { address: string; name: string }): void {
        const kept = editedName.current;
        const entry =
            !typedEntry.name && kept && core.sameAddress(kept.address, typedEntry.address)
                ? { ...typedEntry, name: kept.name }
                : typedEntry;
        if (!looksLikeAddress(entry.address)) return;
        const rest = kept?.rest ?? "";
        editedName.current = null;
        if (value.some((held) => core.sameAddress(held.address, entry.address))) {
            setTyped(rest);
            return;
        }
        onChange([...value, { name: entry.name, address: entry.address.trim().toLowerCase() }]);
        setTyped(rest);
        offered.clear();
    }

    return (
        <div className="flex items-start gap-2 text-[12px] text-muted-foreground">
            <span className="w-12 shrink-0 pt-1.5">{label}</span>
            <div className="min-w-0 flex-1">
                <div
                    ref={chips}
                    className={cn(
                        "flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-border bg-field px-1.5 py-1",
                        invalid && "border-danger"
                    )}
                >
                    {value.map((entry) => (
                        <RecipientChip
                            key={entry.address}
                            entry={entry}
                            onRemove={() => {
                                onChange(value.filter((held) => held.address !== entry.address));
                                setTimeout(() => box.current?.focus(), 0);
                            }}
                            onEdit={() => {
                                // Back into the box as text, the name kept for
                                // when the same address is finished again.
                                onChange(value.filter((held) => held.address !== entry.address));
                                editedName.current = {
                                    address: entry.address,
                                    name: entry.name,
                                    rest: typed.trim() ? typed : ""
                                };
                                setTyped(entry.address);
                                setLeft(false);
                                // After the menu has handed the focus back to its
                                // trigger, which is about to be gone.
                                setTimeout(() => box.current?.focus(), 0);
                            }}
                        />
                    ))}
                    <Input
                        ref={box}
                        autoFocus={autoFocus}
                        value={typed}
                        aria-label={label}
                        aria-invalid={invalid || undefined}
                        className="h-6 min-w-[8rem] flex-1 border-0 bg-transparent px-1 text-[13px]"
                        onChange={(event) => {
                            setTyped(event.target.value);
                            if (!event.target.value) editedName.current = null;
                            setLeft(false);
                        }}
                        onBlur={() => {
                            setLeft(true);
                            // Leaving the field finishes what is in it. Losing a
                            // typed address because somebody clicked Send is the
                            // single most annoying bug a composer can have.
                            if (looksLikeAddress(typed)) commit({ address: typed, name: "" });
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowDown" && suggestions.length > 0) {
                                event.preventDefault();
                                offered.move(1);
                                return;
                            }
                            if (event.key === "ArrowUp" && suggestions.length > 0) {
                                event.preventDefault();
                                offered.move(-1);
                                return;
                            }
                            if (
                                event.key === "Enter" ||
                                event.key === "Tab" ||
                                event.key === "," ||
                                event.key === ";"
                            ) {
                                const chosen = suggestions[highlight];
                                if (event.key === "Enter" && chosen) {
                                    event.preventDefault();
                                    commit(chosen);
                                    return;
                                }
                                if (looksLikeAddress(typed)) {
                                    event.preventDefault();
                                    commit({ address: typed, name: "" });
                                    return;
                                }
                                // Enter in this box is never anything else's.
                                // Left to travel it reached the list behind the
                                // composer, which opened whichever conversation
                                // its cursor happened to be on - in the middle of
                                // somebody typing an address.
                                if (event.key === "Enter") event.preventDefault();
                                return;
                            }
                            if (event.key === "Escape" && suggestions.length > 0) {
                                // The list, not the composer: Escape closes the
                                // nearest thing that is open.
                                event.preventDefault();
                                event.stopPropagation();
                                offered.clear();
                                return;
                            }
                            if (event.key === "Backspace" && typed === "" && value.length > 0) {
                                onChange(value.slice(0, -1));
                            }
                        }}
                    />
                </div>
                {invalid ? (
                    <p className="mt-0.5 text-[11px] text-danger">{t("recipients.invalid")}</p>
                ) : null}

                <ContactSuggestionList
                    anchor={chips}
                    suggestions={suggestions}
                    highlight={highlight}
                    onHighlight={offered.setHighlight}
                    onChoose={(entry) => {
                        commit(entry);
                        box.current?.focus();
                    }}
                />
            </div>
        </div>
    );
}

/**
 * One recipient, with the address it actually goes to on it.
 *
 * It used to draw only the name, which left nobody able to see where the mail
 * was going: the address lived in a hover title alone and a click on the chip
 * did nothing. Now the address sits beside the name, muted and cut off before
 * the name is, the full value is the tooltip, and the chip is a button whose
 * menu shows the address with Copy, Edit and Remove. Backspace or Delete on a
 * focused chip removes it.
 */
function RecipientChip({
    entry,
    onRemove,
    onEdit
}: {
    entry: core.MailAddress;
    onRemove: () => void;
    onEdit: () => void;
}) {
    const t = useTranslations("mailCompose");
    const tMail = useTranslations("mail");
    const toast = useToast();
    const { copy } = useCopied();
    const name = entry.name.trim();
    // A name only when it says something the address does not; a chip with no
    // name is its address.
    const named = name.length > 0 && !core.sameAddress(name, entry.address);
    const full = named ? `${name} <${entry.address}>` : entry.address;
    // A reply, a forward or a saved draft can arrive with an address the field
    // itself would never have taken.
    const invalid = !looksLikeAddress(entry.address);

    return (
        <span
            className={cn(
                "flex min-w-0 max-w-full items-center gap-1 rounded bg-card px-1.5 py-0.5 text-[12px] text-foreground",
                invalid && "bg-danger-soft text-danger ring-1 ring-danger"
            )}
        >
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button
                        type="button"
                        title={invalid ? `${full} - ${t("recipients.invalid")}` : full}
                        aria-label={t(invalid ? "recipients.chipInvalid" : "recipients.chip", {
                            address: full
                        })}
                        aria-invalid={invalid || undefined}
                        className="flex min-w-0 items-center gap-1 rounded text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onKeyDown={(event) => {
                            if (event.key === "Backspace" || event.key === "Delete") {
                                event.preventDefault();
                                onRemove();
                            }
                        }}
                    >
                        {invalid ? <AlertTriangle className="size-3 shrink-0" aria-hidden /> : null}
                        {named ? (
                            <>
                                <span className="min-w-0 shrink truncate">{name}</span>
                                <span className="min-w-0 shrink-[2] truncate text-foreground-subtle">
                                    {entry.address}
                                </span>
                            </>
                        ) : (
                            <span className="min-w-0 truncate">{entry.address}</span>
                        )}
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-w-[min(24rem,calc(100vw-2rem))]">
                    <DropdownMenuLabel className="normal-case tracking-normal">
                        {named ? (
                            <span className="block truncate text-foreground" title={name}>
                                {name}
                            </span>
                        ) : null}
                        <span className="block select-text break-all font-normal">
                            {entry.address}
                        </span>
                        {invalid ? (
                            <span className="block font-normal text-danger">
                                {t("recipients.invalid")}
                            </span>
                        ) : null}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        onSelect={() => {
                            void copy(entry.address).then((done) =>
                                toast.show({
                                    title: done
                                        ? t("recipients.copied")
                                        : tMail("address.copyRefused")
                                })
                            );
                        }}
                    >
                        <Copy className="size-3.5" aria-hidden />
                        {t("recipients.copy")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={onEdit}>
                        <Pencil className="size-3.5" aria-hidden />
                        {t("recipients.edit")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="danger" onSelect={onRemove}>
                        <Trash2 className="size-3.5" aria-hidden />
                        {t("recipients.removeOne")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <button
                type="button"
                aria-label={t("recipients.remove", { address: entry.address })}
                title={t("recipients.remove", { address: entry.address })}
                className="shrink-0 text-foreground-subtle hover:text-foreground"
                onClick={onRemove}
            >
                <X className="size-3 shrink-0" aria-hidden />
            </button>
        </span>
    );
}

/** Whether the server will take it: the shared address schema itself, so a chip
 *  the field accepts is never one the send refuses. */
function looksLikeAddress(value: string): boolean {
    return core.mailAddress.safeParse(value).success;
}
