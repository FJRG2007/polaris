/**
 * What the CRM hands to people outside a shelf, and what its organization
 * roles may do, registered from its manifest (`polaris.shareSubjects` and
 * `polaris.orgPermissionDefs` in package.json). Imported for its effect by the
 * extension on the server and by the screens that open the share dialog in the
 * browser, so both know the words before anything is shared.
 *
 * - `crm.record`: one company, person or opportunity, named "<kind>:<id>",
 *   handed to somebody outside its shelf: its fields, read. Its timeline, the
 *   records around it and every change stay on the shelf.
 * - `crm.dashboard`: one dashboard, its charts counted over its shelf as
 *   somebody who may read only the kinds of record they count. Changing it
 *   stays on the shelf.
 * - `crm.<kind>.edit` / `crm.<kind>.delete`: what an organization's role may do
 *   with each kind of record. Seeing them is not one: being on the roster is
 *   what opens the organization's CRM.
 */

import manifest from "../../package.json";
import { registerAppOrgPermissions, registerAppShareSubjects, type AppOrgPermissionDefinition, type AppShareSubject } from "@polaris/core";

registerAppShareSubjects(manifest.polaris.id, manifest.polaris.shareSubjects as readonly AppShareSubject[]);
registerAppOrgPermissions(manifest.polaris.id, manifest.polaris.orgPermissionDefs as readonly AppOrgPermissionDefinition[]);
