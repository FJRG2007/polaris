/** An installed app's own screens: the layout draws the frame, this checks the screen may be opened. Game servers move on to /game-servers. */

import { InstalledAppTab } from "../installed-screen";

export const dynamic = "force-dynamic";

export default function InstalledAppPage({
    params
}: {
    params: Promise<{ id: string; tab?: string[] }>;
}) {
    return <InstalledAppTab params={params} />;
}
