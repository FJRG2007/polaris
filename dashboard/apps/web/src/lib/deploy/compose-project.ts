/**
 * The compose project names Polaris gives what it deploys. Kept apart from
 * `host-volumes` so the pure rules that read them (`polaris-parts`,
 * `volume-ownership`) do not pull the database in with them.
 */

/** The shape Polaris gives an application's compose project (`releases.ts`). */
export const APP_PROJECT = /^polaris-[0-9a-f]{8}(?:-[a-z0-9]{1,8})?$/;

/** The project a compose object belongs to, with the release marker taken off:
 *  a service that keeps its releases side by side runs each under
 *  `<project>-<marker>`, and all of them belong to the same application. */
export function baseProject(project: string | null): string | null {
    if (!project) return null;
    const match = /^(polaris-[0-9a-f]{8})(?:-[a-z0-9]{1,8})?$/.exec(project);
    return match?.[1] ?? project;
}
