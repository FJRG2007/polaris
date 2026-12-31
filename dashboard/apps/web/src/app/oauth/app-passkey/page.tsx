/**
 * The iPhone app's passkey sheet (/oauth/app-passkey). Public, and it reads and
 * writes nothing: the request is in the URL's fragment, which never reaches the
 * server (`lib/mobile/app-passkey`).
 */

import { AppPasskeyView } from "./app-passkey-view";

export default function AppPasskeyPage() {
    return <AppPasskeyView />;
}
