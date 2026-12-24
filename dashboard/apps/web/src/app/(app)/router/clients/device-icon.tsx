/**
 * The mark of a device in the Clients list: what kind of thing it is, and its
 * operating system's mark where one is known - the same `SystemMark` the Sessions
 * screen draws for a browser's system, so a laptop here and the sign-in from it
 * read alike. A guess is drawn as a guess: the icon says "probably" through its
 * tooltip, never through a different look.
 */

import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { LucideIcon } from "lucide-react";
import type { ClientListing, ListedType } from "@/lib/router/equipment/clients/merge";
import { SystemMark } from "@/components/client-marks";
import type { DeviceGuess, DeviceKind } from "@/lib/router/equipment/clients/device-kind";
import {
    Activity,
    CircleHelp,
    CookingPot,
    Lightbulb,
    Lock,
    Plug,
    Thermometer,
    Cctv,
    Cpu,
    Gamepad2,
    Laptop,
    Printer,
    Router,
    Server,
    Smartphone,
    Speaker,
    Tablet,
    Tv
} from "lucide-react";

const KIND_ICONS: Readonly<Record<DeviceKind, LucideIcon>> = {
    computer: Laptop,
    phone: Smartphone,
    tablet: Tablet,
    tv: Tv,
    printer: Printer,
    console: Gamepad2,
    camera: Cctv,
    speaker: Speaker,
    network: Router,
    server: Server,
    iot: Cpu,
    unknown: CircleHelp
};

/** The finer marks an app's own type gets. */
const LISTED_ICONS: Readonly<Record<ListedType, LucideIcon>> = {
    camera: Cctv,
    plug: Plug,
    light: Lightbulb,
    lock: Lock,
    tv: Tv,
    climate: Thermometer,
    sensor: Activity,
    appliance: CookingPot,
    speaker: Speaker,
    device: Cpu
};

/** What a device's icon stands for, in words: its model where there is one, else its kind. */
export function deviceKindText(
    t: NamespaceTranslator<"router">,
    client: { device: DeviceGuess; listed?: ClientListing }
): string {
    if (client.listed?.type) return t(`devices.listedKind.${client.listed.type}`);
    return client.device.model ?? t(`devices.kind.${client.device.kind}`);
}

export function DeviceIcon({
    guess,
    title,
    className = "size-9",
    listed
}: {
    guess: DeviceGuess;
    /** The finer type an installed app gave it. */
    listed?: ListedType | null;
    /** What the icon stands for, said in words. */
    title: string;
    className?: string;
}) {
    const Icon = listed ? LISTED_ICONS[listed] : KIND_ICONS[guess.kind];
    // Apple's own devices are told apart only by name; the maker's mark is still true.
    const os = guess.os ?? (guess.kind === "unknown" && guess.model === "Apple" ? "macOS" : null);
    return (
        <span
            className={`relative inline-flex shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ${className}`}
            title={title}
            role="img"
            aria-label={title}
        >
            <Icon className="size-1/2" aria-hidden />
            {os ? (
                <span className="absolute -bottom-1 -end-1 flex size-4 items-center justify-center rounded-full bg-background ring-1 ring-border">
                    <SystemMark os={os} className="size-3" />
                </span>
            ) : null}
        </span>
    );
}
