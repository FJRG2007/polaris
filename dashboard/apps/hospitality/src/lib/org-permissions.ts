/**
 * The organization permissions this app declares in its manifest
 * (`polaris.orgPermissionDefs`), registered when its code loads so an
 * organization's role editor lists them and a role can hold them. Imported for
 * its effect by the extension.
 */

import manifest from "../../package.json";
import { registerAppOrgPermissions, type AppOrgPermissionDefinition } from "@polaris/core";

registerAppOrgPermissions(
    manifest.polaris.id,
    manifest.polaris.orgPermissionDefs as readonly AppOrgPermissionDefinition[]
);
