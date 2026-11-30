/**
 * Encrypted files (/drive/encrypted): the account's end-to-end encrypted
 * Drive tree. The shell paints at once; everything inside is opened in the
 * browser, since the server holds nothing it could render.
 */

import { EncryptedView } from "./encrypted-view";
import { requirePermission, sessionCan } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function EncryptedPage() {
    const user = await requirePermission("drive.read");
    const write = await sessionCan(user, "drive.write");
    return <EncryptedView write={write} />;
}
