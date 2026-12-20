import { Globe } from "lucide-react";
import { cn, PolarisStar } from "@polaris/ui";
import { isPolarisClient, markFor, markSrc, MONOCHROME_MARKS } from "@/lib/analytics-marks";

/**
 * The logo of a browser or system a visit ran on. Polaris' own apps (Polaris Desktop,
 * Polaris Mobile) wear Polaris' star; a name with no logo gets the neutral globe.
 * One place for every table that draws one, so none of them can disagree.
 */
export function ClientMark({ type, value }: { type: "browser" | "os"; value: string | null | undefined }) {
    if (type === "browser" && isPolarisClient(value)) return <PolarisStar className="size-4 shrink-0 text-primary" />;
    const file = markFor(type, value);
    if (!file) return <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
    return (
        <img
            src={markSrc(type, file)}
            alt=""
            width={16}
            height={16}
            className={cn("size-4 shrink-0 object-contain", MONOCHROME_MARKS.has(file) && "dark:invert")}
        />
    );
}
