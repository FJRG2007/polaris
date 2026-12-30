/**
 * The newest Polaris Terminal installer for one system, as a redirect to the
 * file itself, so "Download latest version" on a terminal's row starts the
 * download instead of opening a list of releases to pick from.
 *
 * Unauthenticated, like the desktop app's: it only points at a public release.
 * With no system, or no file for it, it opens the release, and with nothing
 * readable from GitHub, the list of them.
 */

import { z } from "zod";
import { loadEnv } from "@polaris/config";
import { publicLimit } from "@/lib/public-limit";
import { pickFile, terminalDownload } from "@/lib/app-releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How `terminal-release.yml` names each system's installer. */
const INSTALLERS = { windows: ".exe", macos: ".dmg", linux: ".appimage" } as const;

const systemSchema = z.enum(["windows", "macos", "linux"]);

export async function GET(request: Request): Promise<Response> {
    const limited = await publicLimit("terminal-release", 60);
    if (limited) return limited;
    const repo = loadEnv().POLARIS_REPO;
    const found = await terminalDownload(repo);
    const system = systemSchema.safeParse(new URL(request.url).searchParams.get("os"));
    const file = found && system.success ? pickFile(found.files, [INSTALLERS[system.data]]) : null;
    return new Response(null, {
        status: 302,
        headers: {
            location:
                file?.url ??
                found?.url ??
                `https://github.com/${repo}/releases?q=terminal-v&expanded=true`,
            "cache-control": "no-store"
        }
    });
}
