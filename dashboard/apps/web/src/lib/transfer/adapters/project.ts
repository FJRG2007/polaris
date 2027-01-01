/**
 * A Deploy project. `orgId` names the organization it sits on; `ownerId` is the
 * person who owns it (on an organization's project, whoever made it).
 *
 * Travels with it: environments, services, databases, domains, deployments and
 * the error-tracking projects tied to it. Stays behind: the servers its services
 * run on (they keep their own owner), teams and organizations that were added to
 * it, and - when the owning person changes - the access tokens minted from it.
 */

import { limitAllows } from "@/lib/deploy-project-access";
import { lines } from "../kinds";
import { prisma } from "@polaris/db";
import { slugify } from "@polaris/deploy";
import type { TransferAdapter } from "../adapter";
import { destinationOrgId, holdsGlobally, holdsInOrg, ownsOrg } from "../helpers";

const MANAGE = "deploy.manage";

/** The person who owns the project after the move. */
function nextOwner(destination: { type: string; userId?: string }, current: string): string {
    return destination.type === "user" && destination.userId ? destination.userId : current;
}

export const projectAdapter: TransferAdapter = {
    kind: "project",
    createPermission: MANAGE,

    async load(id, db = prisma) {
        const row = await db.project.findUnique({ where: { id }, select: { id: true, name: true, orgId: true, ownerId: true } });
        if (!row) return null;
        return { id: row.id, name: row.name, orgId: row.orgId, userId: row.orgId ? null : row.ownerId };
    },

    async authorizeSource(actor, subject) {
        if (!(await holdsGlobally(actor, MANAGE))) return false;
        const row = await prisma.project.findUnique({ where: { id: subject.id }, select: { ownerId: true } });
        if (!row) return false;
        if (!(await limitAllows(actor.id, subject.id, "manage"))) return false;
        // Deleting a project is the owner's alone, and so is giving it away.
        if (row.ownerId === actor.id || actor.isAdmin) return true;
        return subject.orgId !== null && (await ownsOrg(actor, subject.orgId));
    },

    async authorizeDestination(actor, destination) {
        if (!(await holdsGlobally(actor, MANAGE))) return false;
        if (destination.type === "org") return holdsInOrg(actor, destination.orgId, MANAGE);
        return destination.userId === actor.id;
    },

    async clash(db, subject, destination, newName) {
        const row = await db.project.findUniqueOrThrow({ where: { id: subject.id }, select: { ownerId: true, slug: true, name: true } });
        const slug = newName ? slugify(newName) : row.slug;
        if (!slug) return { kind: "name", value: newName ?? row.name };
        const twin = await db.project.findFirst({
            where: { id: { not: subject.id }, ownerId: nextOwner(destination, row.ownerId), slug },
            select: { id: true }
        });
        return twin ? { kind: "name", value: newName ?? row.name } : null;
    },

    async preview(db, subject, destination) {
        const row = await db.project.findUniqueOrThrow({ where: { id: subject.id }, select: { ownerId: true } });
        const ownerChanges = nextOwner(destination, row.ownerId) !== row.ownerId;
        const orgChanges = subject.orgId !== destinationOrgId(destination);
        const [environments, services, databases, telemetry, tokens, ciRules, grantedTeams, targets] = await Promise.all([
            db.environment.count({ where: { projectId: subject.id } }),
            db.application.count({ where: { environment: { projectId: subject.id } } }),
            db.managedDatabase.count({ where: { environment: { projectId: subject.id } } }),
            db.telemetryProject.count({ where: { deployProjectId: subject.id } }),
            ownerChanges ? db.apiKey.count({ where: { projectId: subject.id, ciRuleId: null } }) : Promise.resolve(0),
            ownerChanges ? db.deployCiRule.count({ where: { projectId: subject.id } }) : Promise.resolve(0),
            orgChanges ? db.projectMember.count({ where: { projectId: subject.id, OR: [{ teamId: { not: null } }, { orgId: { not: null } }] } }) : Promise.resolve(0),
            db.application.findMany({ where: { environment: { projectId: subject.id } }, select: { targetId: true }, distinct: ["targetId"] })
        ]);
        return {
            moves: lines([
                { key: "environments", count: environments },
                { key: "services", count: services },
                { key: "databases", count: databases },
                { key: "telemetry", count: telemetry }
            ]),
            drops: lines([
                { key: "tokens", count: tokens + ciRules },
                { key: "teams", count: grantedTeams },
                { key: "servers", count: ownerChanges || orgChanges ? targets.length : 0 }
            ])
        };
    },

    async move(db, subject, destination, newName) {
        const impact = await this.preview(db, subject, destination);
        const row = await db.project.findUniqueOrThrow({ where: { id: subject.id }, select: { ownerId: true } });
        const ownerId = nextOwner(destination, row.ownerId);
        const orgId = destinationOrgId(destination);
        if (ownerId !== row.ownerId) {
            await db.apiKey.deleteMany({ where: { projectId: subject.id } });
            await db.deployCiRule.deleteMany({ where: { projectId: subject.id } });
            await db.projectMember.deleteMany({ where: { projectId: subject.id, userId: ownerId } });
        }
        if (subject.orgId !== orgId) {
            await db.projectMember.deleteMany({ where: { projectId: subject.id, OR: [{ teamId: { not: null } }, { orgId: { not: null } }] } });
        }
        await db.telemetryProject.updateMany({ where: { deployProjectId: subject.id }, data: { ownerId, orgId } });
        await db.project.update({
            where: { id: subject.id },
            data: { ownerId, orgId, ...(newName ? { name: newName, slug: slugify(newName) } : {}) }
        });
        return impact;
    }
};
