/** One adapter per kind of thing that can change owner. */

import type { TransferKind } from "./kinds";
import type { TransferAdapter } from "./adapter";
import { projectAdapter } from "./adapters/project";
import { groupAdapter } from "./adapters/group";
import { computerAdapter } from "./adapters/computer";
import { taskSpaceAdapter } from "./adapters/task-space";
import { installedAppAdapter } from "./adapters/installed-app";
import { cloudAccountAdapter } from "./adapters/cloud-account";

const ADAPTERS: Record<TransferKind, TransferAdapter> = {
    computer: computerAdapter,
    group: groupAdapter,
    project: projectAdapter,
    app: installedAppAdapter,
    space: taskSpaceAdapter,
    cloud: cloudAccountAdapter
};

export function adapterFor(kind: TransferKind): TransferAdapter {
    return ADAPTERS[kind];
}
