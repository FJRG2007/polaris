/**
 * What Remote desktops hands to people, registered from its manifest
 * (`polaris.shareSubjects`). Imported for its effect by the server code and by
 * the screen that opens the share dialog, so both know the words.
 *
 * - `remote-desktops.computer`: one computer somebody may open (`connect`).
 *
 * Its organization permissions (`polaris.orgPermissionDefs`) are registered
 * here too, so an organization's role editor can grant them.
 */

import manifest from "../../package.json";
import {
    registerAppOrgPermissions,
    registerAppShareSubjects,
    type AppOrgPermissionDefinition,
    type AppShareSubject
} from "@polaris/core";

registerAppShareSubjects(
    manifest.polaris.id,
    manifest.polaris.shareSubjects as readonly AppShareSubject[]
);
registerAppOrgPermissions(
    manifest.polaris.id,
    manifest.polaris.orgPermissionDefs as readonly AppOrgPermissionDefinition[]
);
