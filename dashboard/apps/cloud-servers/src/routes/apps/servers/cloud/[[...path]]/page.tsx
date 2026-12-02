/**
 * The same screen at the address it had before Servers left Apps. An installed
 * app updates on its own, so this release can run on a Polaris that has not
 * been updated yet and still asks for its screens here.
 */

import { requireCloudUser } from "../../../../../lib/service";
import Page from "../../../../servers/cloud/[[...path]]/page";

export const dynamic = "force-dynamic";

export default async function FormerAddress(props: Parameters<typeof Page>[0]) {
    await requireCloudUser();
    return Page(props);
}
