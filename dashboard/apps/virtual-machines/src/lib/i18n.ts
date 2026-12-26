/**
 * Virtual machines' words on the server: the reader's language from the host,
 * the messages from the app's own catalogs.
 */

import { host } from "@polaris/app-host";
import type { Translator } from "@polaris/core";
import { vmCatalogs, type VmKey } from "../../messages";

export type VmTranslator = Translator<VmKey>;

/** The translator for whoever is reading this request. */
export async function vmT(): Promise<VmTranslator> {
    return vmCatalogs.translator(await host.i18nRequest.getLocale(), "virtualMachines", await host.i18nRequest.getClient());
}
