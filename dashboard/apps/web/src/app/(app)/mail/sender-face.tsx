"use client";

/**
 * The face beside a conversation.
 *
 * A column of names is harder to scan than a column of faces, and almost every
 * message in a mailbox comes from an organization with a mark. Drawn by the
 * shared `MarkFace` - the same letters, plate and measuring every site logo in
 * Polaris gets - from Mail's own route, which tries the sender's own face (a
 * colleague here, their Gravatar) before their site's logo.
 *
 * The picture is fetched by Polaris rather than by the browser, so the sender's
 * site learns that a server asked and nothing about the reader.
 */

import { MarkFace } from "@/components/site-logo";

/** The name a sender is drawn by: what they call themselves, else the part of
 *  their address before the `@`, else the address. Never empty while there is
 *  an address, so there are always letters to draw. */
export function senderLabel(name: string, address: string): string {
    return name.trim() || address.split("@")[0] || address;
}

export function SenderFace({
    name,
    address,
    size = 28,
    className
}: {
    name: string;
    address: string;
    size?: number;
    className?: string;
}) {
    const label = senderLabel(name, address);
    return (
        <MarkFace
            image={address ? `/api/mail/face/${encodeURIComponent(address)}` : null}
            label={label}
            tint={address || label}
            size={size}
            // A mailbox is a long list; the rows below the fold are asked for as
            // they come near, with their letters showing until then.
            lazy
            className={className}
        />
    );
}
