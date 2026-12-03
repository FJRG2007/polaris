/**
 * Remote desktops' words on the server: the reader's language from the host,
 * the messages from the app's own catalogs. See dashboard/docs/i18n.md.
 */

import { host } from "@polaris/app-host";
import type { Translator } from "@polaris/core";
import { remoteDesktopsCatalogs, type RemoteDesktopsKey } from "../../messages";

export type RemoteDesktopsTranslator = Translator<RemoteDesktopsKey>;

/** The translator for whoever is reading this request. */
export async function remoteDesktopsT(): Promise<RemoteDesktopsTranslator> {
    return remoteDesktopsCatalogs.translator(await host.i18nRequest.getLocale(), "remoteDesktops", await host.i18nRequest.getClient());
}
