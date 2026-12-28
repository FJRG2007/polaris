/**
 * What the settings screen is told, and what it may ask.
 *
 * The screen never sees the key: it is told whether the deck is connected,
 * to which Polaris and as whom, how a connect it started is going, and the
 * catalog entries the action it belongs to can be set to.
 */

import { z } from "zod";
import { hub } from "./hub";
import { updateFor } from "./update";
import streamDeck from "@elgato/streamdeck";
import { canUpdateNow, updateNow, updateState, type UpdateRun } from "./self-update";
import { offered, type Surface } from "./surfaces";

/** What the screen may send. Anything else is ignored. */
const messageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("hello") }),
    z.object({ type: z.literal("connect"), address: z.string().max(300) }),
    z.object({ type: z.literal("cancel") }),
    z.object({ type: z.literal("disconnect") }),
    z.object({ type: z.literal("refresh") }),
    z.object({ type: z.literal("updateNow") }),
    z.object({
        type: z.literal("choices"),
        action: z.string().max(80),
        field: z.string().max(40),
        query: z.string().max(100)
    })
]);

/** The "Update now" this plugin started: the job closes the app when it swaps
 *  the plugin, so a copy still running long after it did not get updated. */
let updateRun: UpdateRun = null;

/** Tell the open settings screen where things stand. */
export async function tellInspector(surface: Surface): Promise<void> {
    await streamDeck.ui.sendToPropertyInspector({
        type: "status",
        link: hub.link,
        address: hub.credentials?.address ?? null,
        account: hub.credentials?.account ?? null,
        // On a local address of the same Polaris while the usual one is down.
        local: hub.credentials ? hub.client.addressWords(hub.credentials) !== null : false,
        connecting: hub.connecting,
        update: withUpdateNow(
            updateFor(hub.latest, hub.client.version, hub.credentials?.address ?? null)
        ),
        catalogue: offered(hub.catalogue, surface) as never,
        locked: hub.locked as never
    });
}

/** Act on what the settings screen sent. */
export async function fromInspector(payload: unknown, surface: Surface): Promise<void> {
    const parsed = messageSchema.safeParse(payload);
    if (!parsed.success) return;
    const message = parsed.data;
    // Answered on its own: a redraw would take the search box's cursor away.
    if (message.type === "choices") {
        const { action, field, query } = message;
        const found = hub.credentials
            ? await hub.client.choices(hub.credentials, action, field, query)
            : null;
        if (found)
            await streamDeck.ui.sendToPropertyInspector({ type: "choices", action, field, query, choices: found });
        return;
    }
    if (message.type === "connect") void hub.connect(message.address);
    else if (message.type === "cancel") hub.cancelConnect();
    else if (message.type === "disconnect") await hub.disconnect();
    else if (message.type === "refresh") await hub.refreshCatalogue(true);
    else if (message.type === "updateNow") updateRun = { ok: await updateNow(), at: Date.now() };
    await tellInspector(surface);
}

/** The notice, told whether this copy can update itself now and how that went. */
function withUpdateNow(update: { version: string; url: string } | null) {
    if (!update) return null;
    return { ...update, now: canUpdateNow(), updating: updateState(updateRun) };
}
