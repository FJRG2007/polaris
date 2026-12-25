"use client";

/**
 * Where the call lives while somebody walks around Polaris.
 *
 * A thin wrapper so the layout - a server component - can mount the provider and
 * the bar without knowing anything about calls, and so an instance where nobody
 * has Chat pays for none of it.
 *
 * The bar knows which conversation is on screen, because that is the one place
 * it must not appear: the room is already there, in full.
 */

import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { desktopBridge } from "@/lib/desktop-bridge";
import { onPhoneNavigate } from "@/lib/mobile-bridge";
import { bindRouter, navigateInApp } from "@/lib/keep-call";
import { TvShareBar } from "@/components/cast/tv-share-bar";
import { CallBar, CallProvider } from "@/app/(app)/chat/call-session";
import { DesktopSharePickerHost } from "@/app/(app)/chat/desktop-share-picker";

export function CallHolder({
    viewerId,
    hasChat,
    children
}: {
    viewerId: string;
    hasChat: boolean;
    children: ReactNode;
}) {
    const pathname = usePathname();
    // The shell's router, for the screens and notices that move the page from
    // outside React (`navigateInApp`): a client navigation keeps the call.
    const router = useRouter();
    useEffect(() => bindRouter((href) => router.push(href)), [router]);
    // The desktop app's search and notices open their paths through the same
    // router, rather than loading the address over the page and the call on it.
    useEffect(() => desktopBridge()?.onNavigate?.((path) => navigateInApp(path)), []);
    // The phone app's notices and answered calls, the same way.
    useEffect(() => onPhoneNavigate((path) => navigateInApp(path)), []);
    // Sharing a screen with a TV needs no chat, only the desktop app's picker.
    if (!hasChat) {
        return (
            <>
                <DesktopSharePickerHost />
                <TvShareBar />
                {children}
            </>
        );
    }

    // The room being looked at, in either of the two shapes one has: a
    // conversation at `/chat/c/<id>` (with or without a message after it), and a
    // meeting at `/chat/meetings/<id>`. Both are places the call is already
    // drawn in full, which is the one place the bar must not appear.
    const onScreen = /^\/chat\/(?:c|meetings)\/([^/]+)/.exec(pathname)?.[1] ?? null;

    return (
        <CallProvider viewerId={viewerId}>
            <CallBar onScreen={onScreen} />
            {/* The desktop app's share picker, drawn wherever the call is. */}
            <DesktopSharePickerHost />
            <TvShareBar />
            {children}
        </CallProvider>
    );
}
