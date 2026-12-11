/**
 * /drive/encrypted: the encrypted files now open as a location of the Drive
 * explorer. Kept as an address so links and bookmarks to it still arrive.
 */

import { redirect } from "next/navigation";
import { ENCRYPTED_SOURCE } from "../types";

export default function EncryptedPage(): never {
    redirect(`/drive?c=${encodeURIComponent(ENCRYPTED_SOURCE)}`);
}
