/**
 * The UniFi Network Application Polaris runs for the operator when they have no
 * controller of their own: what the containers are, how access points on other
 * networks find it, and how far its first-run setup has got. Pure.
 *
 * Two containers under one compose project: the application and the MongoDB it
 * keeps its data in, pinned to 7.0 (the newest the application supports on every
 * release still current). The database's first-start script creates the
 * application's user; it is a file by nature, and the host daemon refuses a
 * control character in an environment value, so it travels base64-encoded and
 * the container's own shell decodes it into place before the database starts.
 *
 * The controller's ports are published on the host: 8443 for its screens, 8080
 * where access points send their inform, 3478/udp for STUN and 10001/udp for
 * discovery on the same network. The dashboard reaches it through the host too.
 */

import type { ComposeSpec } from "@polaris/deploy";
import { UNIFI_CONTROLLER_PROJECT } from "@polaris/deploy";

export const CONTROLLER_PROJECT = UNIFI_CONTROLLER_PROJECT;
export const CONTROLLER_SERVICE = "polaris-unifi";
export const DATABASE_SERVICE = "polaris-unifi-db";

/** UniFi Network Application 10.6.109 (multi-arch index). */
export const CONTROLLER_IMAGE =
    "lscr.io/linuxserver/unifi-network-application:10.6.109@sha256:a353d997851307c29c86e2b9758c66f53711e18b6c1e8da7a3c2d4f6a1a1ac7d";
/** MongoDB 7.0.50 (multi-arch index). */
export const DATABASE_IMAGE =
    "mongo:7.0.50@sha256:3210401160ca092340cc794e2c26a428032b9b7b17cefc96a7e347d894bb1e02";

export const CONTROLLER_PORT = 8443;
export const INFORM_PORT = 8080;
export const DATABASE_NAME = "unifi";

/** What the containers are started with. Kept across a removal, so the data the
 *  volumes still hold opens again with the same secrets. */
export interface ControllerSecrets {
    readonly dbUser: string;
    readonly dbPassword: string;
    readonly rootPassword: string;
}

/** The database's first-start script: the application's user, owner of its
 *  databases. Values are embedded as JSON literals, so nothing in them is code. */
export function databaseInitScript(secrets: ControllerSecrets): string {
    const dbs = ["", "_stat", "_audit", "_restore"].map((suffix) => `${DATABASE_NAME}${suffix}`);
    const roles = [
        { role: "clusterMonitor", db: "admin" },
        ...dbs.map((db) => ({ role: "dbOwner", db }))
    ];
    return [
        "db.getSiblingDB(\"admin\").createUser({",
        `    user: ${JSON.stringify(secrets.dbUser)},`,
        `    pwd: ${JSON.stringify(secrets.dbPassword)},`,
        `    roles: ${JSON.stringify(roles)}`,
        "});",
        ""
    ].join("\n");
}

/** One line of shell: decode the script into the init directory, then hand over
 *  to the image's own entrypoint, with a small cache for a small home network. */
export const DATABASE_START = `printf %s "$POLARIS_INIT_SCRIPT" | base64 -d > /docker-entrypoint-initdb.d/polaris-unifi.js && exec docker-entrypoint.sh mongod --wiredTigerCacheSizeGB 0.25`;

export function controllerSpec(secrets: ControllerSecrets): ComposeSpec {
    return {
        project: CONTROLLER_PROJECT,
        services: [
            {
                name: DATABASE_SERVICE,
                image: DATABASE_IMAGE,
                pullPolicy: "missing",
                env: {
                    MONGO_INITDB_ROOT_USERNAME: "root",
                    MONGO_INITDB_ROOT_PASSWORD: secrets.rootPassword,
                    POLARIS_INIT_SCRIPT: btoa(databaseInitScript(secrets))
                },
                ports: [],
                volumes: [{ source: "unifi-db", target: "/data/db", kind: "volume" }],
                labels: {},
                entrypoint: ["/bin/sh", "-c"],
                command: [DATABASE_START],
                networks: ["default"],
                restart: "unless-stopped",
                memoryMb: 1024
            },
            {
                name: CONTROLLER_SERVICE,
                image: CONTROLLER_IMAGE,
                pullPolicy: "missing",
                env: {
                    PUID: "1000",
                    PGID: "1000",
                    MONGO_USER: secrets.dbUser,
                    MONGO_PASS: secrets.dbPassword,
                    MONGO_HOST: DATABASE_SERVICE,
                    MONGO_PORT: "27017",
                    MONGO_DBNAME: DATABASE_NAME,
                    MONGO_AUTHSOURCE: "admin",
                    MEM_LIMIT: "1024"
                },
                ports: [
                    { host: CONTROLLER_PORT, container: CONTROLLER_PORT },
                    { host: INFORM_PORT, container: INFORM_PORT },
                    { host: 3478, container: 3478, protocol: "udp" },
                    { host: 10001, container: 10001, protocol: "udp" }
                ],
                volumes: [{ source: "unifi-config", target: "/config", kind: "volume" }],
                labels: {},
                networks: ["default"],
                dependsOn: [DATABASE_SERVICE],
                restart: "unless-stopped",
                memoryMb: 1536
            }
        ],
        volumes: ["unifi-db", "unifi-config"],
        networks: []
    };
}

/* -------------------------------------------------------------- first run */

/** Where a controller Polaris started stands. */
export type ControllerPhase =
    /** Containers asked for; the application is not answering yet. */
    | "starting"
    /** Answering, but Polaris's account does not sign in: the first-run setup. */
    | "setup"
    /** Signed in and on the equipment list. */
    | "ready";

/** `/status` is the one route answered without signing in. */
export function controllerUp(text: string): boolean {
    try {
        const parsed: unknown = JSON.parse(text);
        const meta = (parsed as { meta?: { up?: unknown } } | null)?.meta;
        return meta?.up === true;
    } catch {
        return false;
    }
}

type Loose = Record<string, unknown>;

/** A change to one settings section, as `set/setting/<key>/<id>` takes it. */
export interface SettingChange {
    readonly key: "super_mgmt" | "super_identity";
    readonly id: string;
    readonly body: Loose;
}

/**
 * What makes the controller tell adopted access points to inform at `address`
 * rather than at the container's own address, which they cannot reach: the
 * console hostname set to it and the inform host override on. Empty when both
 * already hold. Sections are sent whole with the two fields changed.
 */
export function informHostChanges(sections: readonly unknown[], address: string): SettingChange[] {
    const loose = sections.filter((one): one is Loose => typeof one === "object" && one !== null);
    const section = (key: string) => loose.find((one) => one.key === key);
    const changes: SettingChange[] = [];
    const identity = section("super_identity");
    if (identity && typeof identity._id === "string" && identity.hostname !== address)
        changes.push({ key: "super_identity", id: identity._id, body: { ...identity, hostname: address } });
    const mgmt = section("super_mgmt");
    if (mgmt && typeof mgmt._id === "string" && mgmt.override_inform_host !== true)
        changes.push({ key: "super_mgmt", id: mgmt._id, body: { ...mgmt, override_inform_host: true } });
    return changes;
}
