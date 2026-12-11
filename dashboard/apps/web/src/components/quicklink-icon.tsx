"use client";

/** A quicklink's face: the icon it was given, or its site's own (fetched by Polaris, never by the browser). */

import * as core from "@polaris/core";
import { SiteLogo } from "@/components/site-logo";
import { Book, Bug, Calendar, Code, File, Globe, Link, Mail, Map, Music, Search, ShoppingCart, Star, Video, type LucideIcon } from "lucide-react";

export const QUICKLINK_ICON_GLYPHS: Record<core.QuicklinkIcon, LucideIcon> = {
    link: Link,
    search: Search,
    globe: Globe,
    book: Book,
    code: Code,
    mail: Mail,
    calendar: Calendar,
    map: Map,
    music: Music,
    video: Video,
    cart: ShoppingCart,
    file: File,
    star: Star,
    bug: Bug
};

export function QuicklinkIcon({ quicklink, size = 16 }: { quicklink: Pick<core.Quicklink, "icon" | "link" | "name">; size?: number }) {
    const host = quicklink.icon ? null : core.quicklinkHost(quicklink.link);
    if (host) return <SiteLogo site={host} label={quicklink.name} size={size} />;
    const Glyph = QUICKLINK_ICON_GLYPHS[quicklink.icon ?? (quicklink.link.startsWith("mailto:") ? "mail" : "link")];
    return <Glyph className="shrink-0 text-muted-foreground" style={{ width: size, height: size }} aria-hidden="true" />;
}
