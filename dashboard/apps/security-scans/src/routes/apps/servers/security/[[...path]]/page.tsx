/**
 * The same screen at the address it had before Servers left Apps. An installed
 * app updates on its own, so this release can run on a Polaris that has not
 * been updated yet and still asks for its screens here.
 */

import { requireSecurityUser } from "../../../../../lib/access";
import Page from "../../../../servers/security/[[...path]]/page";

export const dynamic = "force-dynamic";

export default async function FormerAddress(props: Parameters<typeof Page>[0]) {
    await requireSecurityUser();
    return Page(props);
}
