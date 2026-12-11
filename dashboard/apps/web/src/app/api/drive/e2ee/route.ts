/**
 * The signed-in account's end-to-end encrypted Drive: its Drive key, its own
 * switch and the agents' grants it approves. 404 while the feature is not
 * served here. See lib/drive/e2ee/handler.ts.
 */

import { handleDriveE2ee } from "@/lib/drive/e2ee/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    return handleDriveE2ee(request);
}
