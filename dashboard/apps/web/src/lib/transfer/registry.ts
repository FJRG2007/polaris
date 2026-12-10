/** One adapter per kind of thing that can change owner. */

import type { TransferKind } from "./kinds";
import type { TransferAdapter } from "./adapter";
import { projectAdapter } from "./adapters/project";
import { computerAdapter } from "./adapters/computer";
import { taskSpaceAdapter } from "./adapters/task-space";
import { installedAppAdapter } from "./adapters/installed-app";
import { cloudAccountAdapter } from "./adapters/cloud-account";

const ADAPTERS: Record<TransferKind, TransferAdapter> = {
    computer: computerAdapter,
    project: projectAdapter,
    app: installedAppAdapter,
    space: taskSpaceAdapter,
    cloud: cloudAccountAdapter
};

export function adapterFor(kind: TransferKind): TransferAdapter {
    return ADAPTERS[kind];
}
