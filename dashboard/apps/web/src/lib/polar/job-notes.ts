/** A person's instructions for each recurring job (`job-notes-shared.ts`). Server-only. */

import { prisma } from "@polaris/db";
import { readJobNotes, type JobNotes } from "@/lib/polar/job-notes-shared";

/** None when it cannot be read: a job never waits on this. */
export async function jobNotesOf(userId: string): Promise<JobNotes> {
    try {
        const row = await prisma.polarPreference.findUnique({
            where: { userId },
            select: { jobNotes: true }
        });
        return readJobNotes(row?.jobNotes);
    } catch {
        return readJobNotes(null);
    }
}

export async function setJobNotes(userId: string, jobNotes: JobNotes): Promise<void> {
    await prisma.polarPreference.upsert({
        where: { userId },
        create: { userId, jobNotes },
        update: { jobNotes }
    });
}
