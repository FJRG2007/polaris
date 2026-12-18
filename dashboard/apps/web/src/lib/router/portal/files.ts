/**
 * The login pages of a Hotspot, written to the router's files over REST (RouterOS
 * 7.9 and later can create a file with its contents). A page set is harmless until
 * the Hotspot that names its directory exists, so this runs before the records are
 * changed and never needs the router's undo.
 *
 * Server-only.
 */

import { legAddress } from "../equipment/legs";
import type { NetworkPlan } from "../equipment/networks";
import type { RosRecord, RouterOs } from "../equipment/routeros";
import { PORTAL_DIR_PREFIX, portalFiles, type PortalFile } from "./hotspot";

/** Where this router keeps files: some devices hold them under `flash/`. */
export function fileRoot(files: readonly RosRecord[]): string {
    return files.some((one) => one.name === "flash" && one.type === "directory") ? "flash/" : "";
}

/** Every page the plan's portal networks need. */
export function wantedFiles(routerId: string, plan: NetworkPlan, root: string): PortalFile[] {
    return plan.networks.flatMap((network) => {
        const leg = legAddress(network);
        return network.portal && leg
            ? portalFiles(routerId, { id: network.id, gateway: network.gateway, leg }, root)
            : [];
    });
}

/**
 * Brings the router's portal pages to the plan's: written where missing or
 * different, and (once the change is confirmed) removed where no network wants
 * them. Only names under `polaris-portal-` are ever removed.
 */
export async function syncPortalFiles(
    router: RouterOs,
    routerId: string,
    plan: NetworkPlan,
    wasPortal: boolean,
    removeStale: boolean
): Promise<string> {
    const wantsAny = plan.networks.some((one) => one.portal);
    if (!wantsAny && !wasPortal) return "";
    const present = await router.list("/file");
    const root = fileRoot(present);
    const wanted = wantedFiles(routerId, plan, root);
    const byName = new Map(present.map((one) => [one.name ?? "", one] as const));
    // The pass after the change only removes: the pages were written before it.
    // A file cannot be created in a directory that does not exist: the router answers
    // 400. The directory is made first; a router that makes it on its own refuses
    // the second one harmlessly, and the page writes below say if it truly failed.
    const folders = removeStale
        ? []
        : [...new Set(wanted.map((one) => one.name.split("/").slice(0, -1).join("/")))].filter(
              (name) => name !== "" && !byName.has(name)
          );
    for (const name of folders)
        await router.add("/file", { name, type: "directory" }).catch((error: unknown) => {
            console.error("polaris: a portal page directory could not be created:", name, error);
        });
    for (const file of removeStale ? [] : wanted) {
        const found = byName.get(file.name);
        if (!found) await router.add("/file", { name: file.name, contents: file.contents });
        else if (found.contents !== file.contents && found[".id"])
            await router.set("/file", found[".id"], { contents: file.contents });
    }
    if (!removeStale) return root;
    const keep = new Set(wanted.map((one) => one.name));
    const ours = (name: string) =>
        name.startsWith(`${root}${PORTAL_DIR_PREFIX}`) && name !== `${root}${PORTAL_DIR_PREFIX}`;
    // Files first, then the directories left empty.
    const stale = present
        .filter((one) => ours(one.name ?? "") && !keep.has(one.name ?? "") && one[".id"])
        .sort((a, b) => (b.name ?? "").length - (a.name ?? "").length);
    const directories = new Set(wanted.map((one) => one.name.split("/").slice(0, -1).join("/")));
    for (const one of stale)
        if (one.type !== "directory" || !directories.has(one.name ?? ""))
            await router.remove("/file", one[".id"]!).catch(() => undefined);
    return root;
}
