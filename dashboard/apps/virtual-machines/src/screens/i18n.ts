/**
 * Virtual machines' words in the browser, in the language the page is drawn in.
 */

import { hostUi } from "@polaris/app-host/client";
import type { VmTranslator } from "../lib/i18n";
import { vmCatalogs } from "../../messages";

export function useVmT(): VmTranslator {
    return vmCatalogs.translator(hostUi.i18nProvider.useLocale(), "virtualMachines", hostUi.i18nProvider.useClient());
}
