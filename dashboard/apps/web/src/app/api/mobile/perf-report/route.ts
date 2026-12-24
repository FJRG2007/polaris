// A phone app's performance report, sent from its General settings
// (`lib/phone-perf.ts`), into Polaris' own Telemetry project where an
// administrator reads it.
import { actionRoute } from "@/lib/poll-route";
import { backgroundUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { phonePerfReportSchema } from "@/lib/phone-perf-report";
import { capturePhonePerformance } from "@/lib/telemetry/capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A few reports while somebody reproduces a lag; not a stream of them. */
const REPORTS = 5;
const WINDOW_MS = 10 * 60_000;

export const POST = actionRoute(phonePerfReportSchema, async (report) => {
    const user = await backgroundUser();
    if (!user) return { error: "signedOut" as const };
    const limit = await rateLimit(`phone-perf:${user.id}`, REPORTS, WINDOW_MS);
    if (!limit.ok) return { error: "tooMany" as const };
    await capturePhonePerformance(report, { id: user.id, label: user.name || user.email });
    return { ok: true as const };
});
