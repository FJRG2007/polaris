/**
 * Where iOS posts a device's UDID, signed as CMS (Over-the-Air Profile Delivery,
 * cited in `lib/ios-install/apple-files.ts`). The phone's installer has no
 * session: the link in the profile it was given says whose device this is.
 * Answered with a 301, which is what makes Safari open the page again.
 */

import { publicLimit } from "@/lib/public-limit";
import { recordAudit } from "@/lib/audit-service";
import { readLink } from "@/lib/ios-install/tokens";
import { provision } from "@/lib/ios-install/account";
import { installOrigin } from "@/lib/ios-install/origin";
import { enrollDevice, readDeviceAnswer } from "@/lib/ios-install/devices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed answer carries the device's certificate chain: a few KiB. */
const MAX_BYTES = 64 * 1024;

async function readBody(request: Request): Promise<Uint8Array | null> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > MAX_BYTES) return null;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

export async function POST(request: Request): Promise<Response> {
    const limited = await publicLimit("ios-enroll-callback", 20);
    if (limited) return limited;
    const userId = readLink(new URL(request.url).searchParams.get("t"), "enroll");
    if (!userId) return new Response(null, { status: 403 });
    const origin = await installOrigin(request);
    const back = (outcome: "enrolled" | "failed" | "full") =>
        new Response(null, {
            status: 301,
            headers: { location: `${origin ?? ""}/account/downloads?ios=${outcome}#mobile` }
        });
    try {
        const posted = await readBody(request);
        if (!posted) return new Response(null, { status: 413 });
        const answer = readDeviceAnswer(posted);
        if (!(await enrollDevice(userId, answer))) return back("full");
        await recordAudit({
            actorId: userId,
            action: "account.ios-device.enroll",
            targetType: "device",
            metadata: { product: answer.PRODUCT }
        });
        void provision();
        return back("enrolled");
    } catch (caught) {
        console.error("[ios-install] enrollment failed", caught instanceof Error ? caught.name : "");
        return back("failed");
    }
}
