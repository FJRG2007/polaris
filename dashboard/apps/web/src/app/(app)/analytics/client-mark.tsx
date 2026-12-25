import { cn, PolarisStar } from "@polaris/ui";
import { BrowserMark, SystemMark } from "@/components/client-marks";
import { isPolarisClient, markFor, markSrc } from "@/lib/analytics-marks";
import { Bot, Gamepad2, Globe, HelpCircle, Monitor, Smartphone, Tablet, Tv, type LucideIcon } from "lucide-react";

/** Logos the shared marks already draw inline, by `markFor`'s name. */
const SHARED_BROWSERS: Readonly<Record<string, string>> = {
    chrome: "Chrome",
    brave: "Brave",
    firefox: "Firefox",
    safari: "Safari",
    edge: "Edge",
    opera: "Opera",
    vivaldi: "Vivaldi"
};
const SHARED_SYSTEMS: Readonly<Record<string, string>> = {
    windows: "Windows",
    macos: "macOS",
    ios: "iOS",
    linux: "Linux",
    android: "Android"
};

/**
 * The logo of a browser or system a visit ran on. Polaris' own apps (Polaris Desktop,
 * Polaris Mobile) wear Polaris' star; a name with no logo gets the neutral globe.
 * One place for every table that draws one, so none of them can disagree.
 */
export function ClientMark({ type, value }: { type: "browser" | "os"; value: string | null | undefined }) {
    if (type === "browser" && isPolarisClient(value)) return <PolarisStar className="size-4 shrink-0 text-primary" />;
    const file = markFor(type, value);
    if (!file) return <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
    if (type === "browser" && SHARED_BROWSERS[file]) return <BrowserMark browser={SHARED_BROWSERS[file]} className="shrink-0" />;
    if (type === "os" && SHARED_SYSTEMS[file]) return <SystemMark os={SHARED_SYSTEMS[file]} className="shrink-0" />;
    return (
        <img
            src={markSrc(type, file)}
            alt=""
            width={16}
            height={16}
            // Samsung's navy all but disappears on a dark surface, so it gets a light ground there.
            className={cn("size-4 shrink-0 object-contain", file === "samsung" && "rounded-sm dark:bg-white")}
        />
    );
}

const DEVICE_ICONS: Readonly<Record<string, LucideIcon>> = {
    desktop: Monitor,
    mobile: Smartphone,
    tablet: Tablet,
    tv: Tv,
    console: Gamepad2,
    bot: Bot
};

/** The glyph of a kind of device; a kind nobody knows gets a question mark. */
export function DeviceMark({ device }: { device: string }) {
    const Icon = DEVICE_ICONS[device] ?? HelpCircle;
    return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

/** The kind of device a `1920x1080` screen most likely is, from its width. */
export function screenKind(value: string): "mobile" | "tablet" | "desktop" | "unknown" {
    const width = Number.parseInt(value, 10);
    if (!(width > 0)) return "unknown";
    return width < 768 ? "mobile" : width <= 1024 ? "tablet" : "desktop";
}
