/**
 * The text of an automations file fetched from an address, through the same
 * guarded request the HTTP step uses: public addresses only, every redirect hop
 * checked, a capped body. A template link of this server is read from the
 * database instead, so it works on a private network too.
 */

import * as core from "@polaris/core";
import { templateByToken } from "./templates";
import { readBody, send } from "./nodes/http-node";

export async function textFromAddress(address: string): Promise<string | null> {
    const url = new URL(address);
    if (url.pathname.startsWith(core.TEMPLATE_LINK_PREFIX)) {
        const held = await templateByToken(url.pathname.slice(core.TEMPLATE_LINK_PREFIX.length));
        if (held) return JSON.stringify(held);
    }
    try {
        const { response } = await send(
            {
                method: "GET",
                url: url.toString(),
                headers: new Headers({ accept: "application/json" }),
                body: null,
                timeoutMs: 15_000
            },
            { allowLocalNetwork: false, signal: AbortSignal.timeout(20_000) }
        );
        if (!response.ok) return null;
        const body = await readBody(response, "GET");
        return typeof body === "string" ? body : JSON.stringify(body);
    } catch (caught) {
        console.error("polaris: an automations file could not be fetched:", caught);
        return null;
    }
}
