/**
 * The newest published build of the desktop app, for a Windows copy that fell
 * behind: the version and the installer to fetch, so the page it draws can offer
 * "Update Polaris Desktop" with one button instead of an instruction.
 *
 * Unauthenticated on purpose, like the extension's: it reports a public release
 * of a public repository and nothing about this deployment. `null` is the
 * ordinary answer while GitHub is unreachable or nothing is released.
 */

import { loadEnv } from "@polaris/config";
import { desktopDownload, pickFile } from "@/lib/app-releases";
import { publicLimit } from "@/lib/public-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_SECONDS = 600;

/** The release's installer for Windows, named by `forge.config.js`. */
const WINDOWS_INSTALLER = "polaris-setup.exe";

export async function GET(): Promise<Response> {
    const limited = await publicLimit("desktop-release", 60);
    if (limited) return limited;
    const found = await desktopDownload(loadEnv().POLARIS_REPO);
    const setup = found ? pickFile(found.files, [WINDOWS_INSTALLER]) : null;
    return Response.json(
        { version: found?.version ?? null, page: found?.url ?? null, windows: setup?.url ?? null },
        { headers: { "cache-control": `public, max-age=${CACHE_SECONDS}` } }
    );
}
