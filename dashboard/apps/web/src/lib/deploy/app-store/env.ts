/** What a project's services are handed at each deploy to keep values and files,
 *  while the project has that turned on. */

import { prisma } from "@polaris/db";
import { storeKeyOf } from "./keys";

export const storeAddress = (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}/api/v1/store`;

export async function storeEnv(environmentId: string, baseUrl: string): Promise<Record<string, string>> {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, project: { appStore: true } },
        select: { storeKeyVersion: true }
    });
    if (!environment) return {};
    return {
        POLARIS_STORE_URL: storeAddress(baseUrl),
        POLARIS_STORE_KEY: storeKeyOf(environmentId, environment.storeKeyVersion)
    };
}
