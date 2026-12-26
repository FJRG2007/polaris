import { PolarisStar } from "@polaris/ui";
import { SiteLogo } from "@/components/site-logo";
import type { SiteTableRow } from "@/lib/analytics-lists";
import { platformMark } from "@/lib/telemetry/environment";
import { PlatformMarkIcon } from "@/app/(app)/telemetry/platform-marks";

/**
 * A measured site's logo: Polaris' star for Polaris, a service's runtime as
 * Telemetry draws it, else the website's own icon over its letters.
 */
export function SiteMark({ site }: { site: SiteTableRow }) {
    if (site.scope === "polaris") return <PolarisStar className="size-5 shrink-0 text-primary" />;
    const mark = platformMark(site.platform);
    if (mark) return <PlatformMarkIcon mark={mark} className="size-5 shrink-0" />;
    return <SiteLogo site={site.hostnames[0] ?? ""} label={site.label} size={20} />;
}
