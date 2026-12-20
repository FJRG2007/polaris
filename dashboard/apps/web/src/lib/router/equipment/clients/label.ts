/** What a device is listed as: its name, else its maker, else its address. Pure, and
 *  kept apart from the merge so a screen can use it without the maker registry. */

export function labelOf(client: {
    readonly name: string;
    readonly vendor: string | null;
    readonly mac: string;
}): string {
    return client.name || client.vendor || client.mac;
}
