import { PageHeader } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import { DriveExplorer } from "./drive-explorer";
import { requirePermission, sessionCan } from "@/lib/session";
import { managesServers } from "@/lib/drive-root";
import { driveAbilities } from "@/lib/drive-authz";
import { loadDrivePreferences } from "@/lib/drive-preferences";
import { sharedWithOrgSummary } from "@/lib/drive-sharing";
import { ENCRYPTED_SOURCE, isSavedConnection, type ConnectionSummary } from "./types";
import { isPersonalKind, type StorageProviderKind } from "@polaris/core";
import { ensurePersonalDrive, PERSONAL_DRIVE_TAKEN } from "@/lib/personal-drive";
import {
    connectionWebUrl,
    getContainerConnection,
    getSharedConnection,
    listAccessibleConnections
} from "@/lib/storage-service";

export const dynamic = "force-dynamic";

function pick(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/** Parse a stored config JSON string into a plain object (empty on any error). */
function parseConfig(raw: string): Record<string, unknown> {
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

export default async function DrivePage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const t = await getTranslations("drive");
    const user = await requirePermission("drive.read");

    // Everybody has their own drive, and this is where it starts existing. It is
    // one upsert on a row that is already there for everybody who has opened
    // Drive once, and it is what makes the app useful to an account that has
    // never connected a storage - which, before this, opened Drive and found
    // nothing at all.
    //
    // A drive that cannot be opened does not take Drive with it. The one case
    // where it refuses - a row under this account's id that is not its drive -
    // is exactly the one somebody needs the rest of this screen to work out, so
    // the reason is shown on it rather than replacing it with a server error.
    //
    // Only that refusal is passed on. Anything else that fails in there is a
    // storage or a query, and its message names tables and paths - it goes to
    // the log, and the reader is told the one thing that is true and useful.
    //
    // The open shelf does not depend on it, so the two are read together; the
    // listing below does, since it has to include the drive this may have made.
    const [params, orgId, driveNotice] = await Promise.all([
        searchParams,
        scopeOrgIdFor(user.id),
        ensurePersonalDrive(user.id).then(
            (): string | undefined => undefined,
            (caught: unknown) => {
                if (caught instanceof Error && caught.message === PERSONAL_DRIVE_TAKEN) {
                    return PERSONAL_DRIVE_TAKEN;
                }
                console.error("polaris: a personal drive could not be opened:", caught);
                return "Your own drive could not be opened";
            }
        )
    ]);

    // Only the fast, local query runs on the server so the page paints instantly.
    // The actual listing / device metrics load client-side (skeletons + cache),
    // which is what removes the multi-second delay a slow NAS used to add here.
    const connections: ConnectionSummary[] = (await listAccessibleConnections(user.id, orgId)).map(
        (row) => ({
            id: row.id,
            name: row.name,
            kind: row.kind as StorageProviderKind,
            requiresHostd: row.requiresHostd,
            webUrl: connectionWebUrl(row.kind, row.config),
            shared: row.shared,
            // Only whoever runs a connection's rules manages its ACLs and locks; a
            // shared connection is browse-only from the grantee's side, and a server
            // borrowed from the Servers app is managed there, not here. An
            // organization's shelf is nobody's to own, so what answers there is the
            // organization's own permission - carried on the row, because a screen
            // cannot work it out from ownership that does not exist.
            canManageAccess: isSavedConnection(row.id) && (row.manageable || user.isAdmin),
            // Their own drive is theirs to share out of, and nobody's to reconfigure.
            editable:
                isSavedConnection(row.id) &&
                (!row.shared || user.isAdmin) &&
                !isPersonalKind(row.kind),
            // Non-secret config for the edit form; parsed defensively.
            config: parseConfig(row.config),
            // Flag connections whose credentials predate the current master key so the
            // UI can offer a re-key instead of a dead "cannot decrypt" error.
            needsRekey: row.needsRekey
        })
    );

    const requested = pick(params.c);
    // Something somebody shared. The storage it is on is deliberately absent
    // from the sidebar (it is not a location of yours), so it is resolved here
    // and added for this visit, exactly as a container source is.
    if (
        requested &&
        isSavedConnection(requested) &&
        !connections.some((row) => row.id === requested)
    ) {
        const shared = await getSharedConnection(user.id, requested);
        if (shared) {
            connections.unshift({
                id: shared.id,
                name: shared.name,
                kind: shared.kind as StorageProviderKind,
                requiresHostd: shared.requiresHostd,
                webUrl: undefined,
                shared: true,
                rootPath: shared.rootPath,
                canManageAccess: false,
                config: parseConfig(shared.config),
                needsRekey: false
            });
        }
    }

    // A deployed app's container is browsed on demand (Deploy -> View in Drive), not
    // kept in the connections list. When one is explicitly requested, resolve just it
    // and add it so the browser can open it without cluttering the saved connections.
    if (requested?.startsWith("container:") && !connections.some((row) => row.id === requested)) {
        const appId = requested.slice("container:".length);
        const container = await getContainerConnection(user.id, appId);
        if (container) {
            connections.unshift({
                id: container.id,
                name: container.name,
                kind: container.kind as StorageProviderKind,
                requiresHostd: container.requiresHostd,
                webUrl: undefined,
                shared: false,
                canManageAccess: false,
                config: parseConfig(container.config),
                needsRekey: false
            });
        }
    }

    const connectionId = requested ?? connections[0]?.id ?? null;
    const path = pick(params.p) ?? "";
    // An item in this folder to open Share on, as the launcher's Share asks.
    const share = pick(params.share) ?? undefined;

    // What this reader may do here, decided once for the folder they are in.
    // Nothing on the screen is allowed to be the thing that permits a write - the
    // server checks again - but a screen offering New folder, Rename and Delete
    // to somebody with read-only access lies four times and then shows an error,
    // which reads as Polaris being broken rather than as a permission they do not
    // have.
    const [abilities, preferences, serverFolders] = await Promise.all([
        connectionId === ENCRYPTED_SOURCE
            ? // The encrypted tree is this account's alone: what it may do there is its Drive permission.
              sessionCan(user, "drive.write").then((write) => ({
                  read: true,
                  write,
                  remove: write
              }))
            : connectionId
              ? driveAbilities(user.id, connectionId, path)
              : { read: true, write: false, remove: false },
        loadDrivePreferences(user.id),
        managesServers(user.id)
    ]);

    // On a company shelf: what other organizations and people gave to this one as a
    // whole, so the receiving side finds it from where it works.
    const sharedWithOrg = orgId ? await sharedWithOrgSummary(orgId) : null;

    return (
        <>
            <PageHeader title={t("pages.drive.title")} description={t("pages.drive.description")} />
            <DriveExplorer
                connections={connections}
                connectionId={connectionId}
                path={path}
                notice={driveNotice}
                abilities={abilities}
                confirmTrash={preferences.confirmTrash}
                serverFolders={serverFolders}
                share={share}
                sharedWithOrg={sharedWithOrg ? { ...sharedWithOrg, orgId: orgId ?? "" } : null}
            />
        </>
    );
}
