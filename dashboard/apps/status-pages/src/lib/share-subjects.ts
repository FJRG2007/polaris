/**
 * What Status pages hands to people, registered from its manifest
 * (`polaris.shareSubjects` in package.json). Imported for its effect by the
 * extension and the access code on the server, and by the screens that open the
 * share dialog in the browser, so both know the words before anything is
 * shared.
 *
 * - `status.page`: one page handed to somebody to keep up to date; deleting it
 *   and every other page stay with whoever runs status pages.
 */

import manifest from "../../package.json";
import { registerAppShareSubjects, type AppShareSubject } from "@polaris/core";

registerAppShareSubjects(manifest.polaris.id, manifest.polaris.shareSubjects as readonly AppShareSubject[]);
