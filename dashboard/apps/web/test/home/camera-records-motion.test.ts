/**
 * A camera that detects records on motion unless somebody turned it off.
 *
 * The column used to default to "off" while the form defaulted to "motion", so
 * cameras added any other way detected movement and kept nothing. The default and
 * the one-time move of existing cameras are pinned here.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cameraFieldsSchema } from "@polaris-app/places/src/lib/schemas";

const db = join(__dirname, "../../../../packages/db/prisma");
const migration = readFileSync(
    join(db, "migrations/20290406000000_camera_records_motion/migration.sql"),
    "utf8"
);
const schema = readFileSync(join(db, "schema.prisma"), "utf8");

describe("the recording default", () => {
    it("is motion in the database model", () => {
        expect(schema).toMatch(/recording\s+String\s+@default\("motion"\)/);
    });

    it("is motion in the form schema", () => {
        const recording = cameraFieldsSchema.shape.recording.parse(undefined);
        expect(recording).toBe("motion");
    });
});

describe("the migration", () => {
    it("sets the column default", () => {
        expect(migration).toContain(
            `ALTER TABLE "Camera" ALTER COLUMN "recording" SET DEFAULT 'motion'`
        );
    });

    it("moves only enabled, mains-powered cameras that detect and record nothing", () => {
        const update = migration.split("\n").find((line) => line.startsWith("UPDATE"));
        expect(update).toBe(
            `UPDATE "Camera" SET "recording" = 'motion' WHERE "recording" = 'off' AND "detector" <> 'none' AND "enabled" = true AND "power" = 'mains';`
        );
    });

    it("adds the favorite flag additively and can run twice", () => {
        expect(migration).toContain(
            `ALTER TABLE "CameraEvent" ADD COLUMN IF NOT EXISTS "favorite" BOOLEAN NOT NULL DEFAULT false`
        );
        expect(schema).toMatch(/favorite\s+Boolean\s+@default\(false\)/);
    });
});
