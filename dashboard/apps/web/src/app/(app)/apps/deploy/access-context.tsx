"use client";

/**
 * What the person looking at this project may do in it, for the screens under it.
 *
 * The server decides access and enforces it at every write; this is the same
 * answer carried into the tree so a control nobody can use is not drawn at all.
 * A button that exists and then refuses is a worse screen than a button that was
 * never there, and hiding one here is a courtesy rather than a defense - the
 * action re-resolves the same access on its own.
 *
 * Seeded from the server per project rather than fetched, so the first paint
 * already knows. Anything rendered outside a project - the Deploy landing, the
 * Containers app reusing a panel - gets the full set, because it is showing
 * things the reader reached some other way and this has nothing to say about it.
 */

import { createContext, useContext, type ReactNode } from "react";
import { ALL_PROJECT_CAPABILITIES, type ProjectCapability } from "@polaris/core";

const ProjectAccessContext = createContext<readonly ProjectCapability[]>(ALL_PROJECT_CAPABILITIES);
/** Whether the reader owns the project. Some screens elsewhere (Places) are the
 *  owner's own, so a way into them is drawn only for the owner. */
const ProjectOwnerContext = createContext(true);

export function ProjectAccessProvider({
    capabilities,
    isOwner = true,
    mayExport = true,
    children
}: {
    capabilities: readonly ProjectCapability[];
    isOwner?: boolean;
    mayExport?: boolean;
    children: ReactNode;
}) {
    return (
        <ProjectAccessContext.Provider value={capabilities}>
            <ProjectOwnerContext.Provider value={isOwner}>
                <ProjectExportContext.Provider value={mayExport}>
                    {children}
                </ProjectExportContext.Provider>
            </ProjectOwnerContext.Provider>
        </ProjectAccessContext.Provider>
    );
}

/** False when an access limit keeps the reader from taking everything out. */
const ProjectExportContext = createContext(true);

/** Ask whether the reader holds one capability here. */
export function useProjectCan(): (capability: ProjectCapability) => boolean {
    const held = useContext(ProjectAccessContext);
    return (capability) => held.includes(capability);
}

/** Whether the reader owns this project. */
export function useProjectIsOwner(): boolean {
    return useContext(ProjectOwnerContext);
}

/** Whether the reader may take a project's data out in one piece. */
export function useProjectMayExport(): boolean {
    return useContext(ProjectExportContext);
}
