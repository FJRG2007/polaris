"use client";

/**
 * One address in an open message, and what can be done with it.
 *
 * A mail client's header is a row of people, and every one of them is something
 * somebody wants to act on: copy it into a form, write to them, find the rest of
 * what they sent, stop them writing. Polaris drew them as text, so all of that
 * meant selecting the address by hand and hoping the selection did not take the
 * name with it.
 *
 * So each one is a chip: a copy button under the pointer, and the rest on the
 * right-click - which is where every mail client anybody has used keeps it.
 *
 * **The name and the address are shown together only when they differ.** Half of
 * what arrives sets the display name to the address itself, and that drew the
 * same string twice on one line with a dash between it, which reads as two
 * different people to somebody scanning.
 */

import * as core from "@polaris/core";
import { useMail } from "./mail-shell";
import { filterLikeHref } from "./filter-like";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useState } from "react";
import { Check, Copy, ListFilter, Mail, Search, ShieldBan } from "lucide-react";
import {
    cn,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
    useToast
} from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** How long the tick stays after a copy. Long enough to be seen, short enough
 *  that the button is a copy button again before anybody reaches for it twice. */
const COPIED_MS = 1200;

export function AddressChip({
    entry,
    /** The mailbox this message is in, which is whose block list a block would
     *  be written to. Without it the menu offers no block: a rule has to belong
     *  to a mailbox. */
    accountId,
    onBlock,
    after,
    className
}: {
    entry: core.MailAddress;
    accountId?: string;
    onBlock?: (accountId: string, address: string, name?: string) => void;
    /**
     * What follows this address in a list of them - the comma between two
     * recipients.
     *
     * It belongs to the chip rather than to whoever is drawing the list, because
     * the chip does not end where it appears to: the copy button after the
     * address is only transparent, never absent, so it holds its width whether
     * or not anybody is pointing at it. A comma written after the chip was
     * therefore a comma written after an invisible button, sitting a clear gap
     * away from the address it belongs to - and wrapping onto its own line.
     */
    after?: string;
    className?: string;
}) {
    const toast = useToast();
    const t = useTranslations("mail");
    const { openComposer } = useMail();
    const [copied, setCopied] = useState(false);

    // What they are called, or the address itself where nobody ever said - never
    // the part before the `@`, and the reasoning for that lives with the rule in
    // `core.addressName`. The names that can be filled in are, from the address
    // book, before the header ever reaches here - see `withKnownNames`.
    const label = core.addressName(entry);
    // The address, unless it is what the label already says.
    const second = core.sameAddress(label, entry.address) ? "" : entry.address;

    const copy = useCallback(() => {
        void (async () => {
            try {
                await writeClipboardText(entry.address);
                setCopied(true);
                setTimeout(() => setCopied(false), COPIED_MS);
            } catch {
                // A browser that refuses the clipboard - no permission, an
                // insecure origin - is not something to fail silently over:
                // the address is right there to be selected instead.
                toast.show({ title: t("address.copyRefused") });
            }
        })();
    }, [entry.address, toast, t]);

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <span
                    className={cn(
                        "group/address inline-flex min-w-0 items-baseline gap-1",
                        className
                    )}
                >
                    <span className="truncate" title={entry.address}>
                        {label}
                    </span>
                    {second ? (
                        <span className="min-w-0 truncate text-foreground-subtle">{second}</span>
                    ) : null}
                    {/* Against the address rather than spaced off it: the row
                        sets a gap between everything in the chip, and a comma is
                        punctuation on the preceding word, not another item. */}
                    {after ? <span className="-ms-1 shrink-0">{after}</span> : null}
                    {/* Under the pointer, and reachable from the keyboard: the
                        chip is in a header somebody tabs through, and a control
                        that only exists on hover is one nobody using a keyboard
                        has. */}
                    <button
                        type="button"
                        onClick={(event) => {
                            event.stopPropagation();
                            copy();
                        }}
                        aria-label={t("address.copyNamed", { address: entry.address })}
                        title={t("address.copyNamed", { address: entry.address })}
                        // `self-center` because the row aligns on the text
                        // baseline and this button holds only an icon: a box with
                        // no text in it has no baseline of its own to sit on, so
                        // it hung below the address it belongs to.
                        //
                        // `-ml-1` for the same reason the comma has it. The row
                        // sets a gap between everything in the chip, and this
                        // control is transparent rather than absent - so that gap
                        // was drawn twice around something nobody can see, which
                        // is the hole that opened up between one address and the
                        // next.
                        className="-ms-1 shrink-0 self-center rounded p-0.5 text-foreground-subtle opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/address:opacity-100"
                    >
                        {copied ? (
                            <Check className="size-3 shrink-0 text-success" aria-hidden />
                        ) : (
                            <Copy className="size-3 shrink-0" aria-hidden />
                        )}
                    </button>
                </span>
            </ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem onSelect={copy}>
                    <Copy className="size-3.5 shrink-0" aria-hidden />
                    {t("address.copy")}
                </ContextMenuItem>
                <ContextMenuItem
                    onSelect={() =>
                        openComposer({ to: [{ name: entry.name, address: entry.address }] })
                    }
                >
                    <Mail className="size-3.5 shrink-0" aria-hidden />
                    {t("address.newMessage")}
                </ContextMenuItem>
                <ContextMenuItem asChild>
                    <a href={`/mail?q=${encodeURIComponent(entry.address)}`}>
                        <Search className="size-3.5 shrink-0" aria-hidden />
                        {t("address.findMail")}
                    </a>
                </ContextMenuItem>
                {accountId ? (
                    <ContextMenuItem asChild>
                        <a href={filterLikeHref(accountId, entry.address, "", entry.name)}>
                            <ListFilter className="size-3.5 shrink-0" aria-hidden />
                            {t("address.filterFrom")}
                        </a>
                    </ContextMenuItem>
                ) : null}
                {accountId && onBlock ? (
                    <>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                            className="text-danger"
                            onSelect={() => onBlock(accountId, entry.address, entry.name)}
                        >
                            <ShieldBan className="size-3.5 shrink-0" aria-hidden />
                            {t("address.block")}
                        </ContextMenuItem>
                    </>
                ) : null}
            </ContextMenuContent>
        </ContextMenu>
    );
}
