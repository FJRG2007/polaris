/**
 * The enrollment profile a member installs on their iPhone: it makes iOS post
 * the device's UDID back here, in a link that names the member for half an hour.
 */

import { apiUser } from "@/lib/api-session";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { signLink } from "@/lib/ios-install/tokens";
import { getTranslations } from "@/lib/i18n/request";
import { rateLimit } from "@/lib/rate-limit-service";
import { readAccount } from "@/lib/ios-install/account";
import { installOrigin } from "@/lib/ios-install/origin";
import { enrollmentProfile } from "@/lib/ios-install/apple-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const allowed = await rateLimit(`ios-enroll:${user.id}`, 10, 60_000);
    if (!allowed.ok) return new Response(null, { status: 429 });
    const origin = await installOrigin(request);
    if (!origin || !(await readAccount())) return new Response(null, { status: 404 });
    const t = await getTranslations("account");
    const token = signLink(user.id, "enroll", 30 * 60_000);
    const profile = enrollmentProfile({
        callbackUrl: `${origin}/api/mobile/ios/enroll/callback?t=${token}`,
        name: t("downloads.mobile.paidProfileName"),
        description: t("downloads.mobile.paidProfileDescription")
    });
    return new Response(profile, {
        headers: {
            ...downloadTicketHeaders(request),
            "content-type": "application/x-apple-aspen-config",
            "content-disposition": 'attachment; filename="polaris.mobileconfig"',
            "cache-control": "no-store"
        }
    });
}
