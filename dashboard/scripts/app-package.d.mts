/** An app's package.json with its `polaris` manifest assembled (see `app-package.mjs`). */
export type AppPackage = Record<string, any> & { polaris?: Record<string, any> };

export function assembleAppPackage(pkg: AppPackage, dir: string): AppPackage;

export function readAppPackage(location: string | URL): AppPackage;
