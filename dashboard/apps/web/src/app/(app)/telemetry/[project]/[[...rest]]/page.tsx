/**
 * One telemetry project (/telemetry/<project>[/<section>[/<id>]]): its issues,
 * an issue, its event stream, an event, its releases, and its setup.
 *
 * Every one of them is drawn by the project's layout, which reads the section
 * from the address (`projectRouteOf`) so that choosing one changes the section
 * at once and leaves the heading and the rail where they are (BUG-0333). This
 * page is what makes each address a route, and asks the same question of the
 * reader the layout does; it has nothing of its own to draw.
 */

import { telemetryScreen } from "../../screen";

export const dynamic = "force-dynamic";

export default async function TelemetryProjectPage() {
    await telemetryScreen();
    return null;
}
