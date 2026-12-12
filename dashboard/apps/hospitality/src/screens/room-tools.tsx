"use client";

/**
 * A manager's rooms while editing the floor: add one (empty, or starting with
 * the tables of the room on screen), move the room on screen left or right
 * among the tabs, and delete it. Renaming is the floor editor's own name field.
 *
 * Every change shows at once and is put back if the server refuses it. A room
 * whose tables have an open check is not deleted: the dialog names the table
 * before anyone presses the button, and the server refuses it anyway.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useState } from "react";
import { TOUCH, WIDE } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import { roomName } from "../model/room-schemas";
import type { OrderView, RoomView } from "../lib/orders";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { addRoomAction, deleteRoomAction, orderRoomsAction } from "../actions/rooms";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    useToast
} from "@polaris/ui";

/** The first table of `room` that still has an open check, if any. */
export function busyTable(
    room: RoomView,
    byTable: ReadonlyMap<string | null, OrderView>
): string | null {
    return room.tables.find((x) => byTable.has(x.id))?.name ?? null;
}

/** `rooms` with the one at `index` moved by `step` (-1 left, 1 right); the same array when it cannot move. */
export function moveRoom<T>(rooms: readonly T[], index: number, step: -1 | 1): readonly T[] {
    const to = index + step;
    if (index < 0 || to < 0 || to >= rooms.length) return rooms;
    const next = [...rooms];
    [next[index], next[to]] = [next[to]!, next[index]!];
    return next;
}

export function RoomTools(props: {
    venueId: string;
    rooms: readonly RoomView[];
    room: RoomView;
    byTable: ReadonlyMap<string | null, OrderView>;
    /** Shows a new list of rooms at once (null puts the server's back). */
    onRooms: (rooms: RoomView[] | null) => void;
    onPick: (roomId: string) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [adding, setAdding] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const index = props.rooms.findIndex((r) => r.id === props.room.id);
    const failed = (caught: Error) => {
        props.onRooms(null);
        toast.show({ title: t("errors.saveFailed"), body: caught.message });
    };
    const move = (step: -1 | 1) => {
        const next = moveRoom(props.rooms, index, step);
        if (next === props.rooms) return;
        props.onRooms([...next]);
        unwrap(
            () => orderRoomsAction({ venueId: props.venueId, roomIds: next.map((r) => r.id) }),
            t("errors.saveFailed")
        )
            .then(() => props.onRooms(null))
            .catch(failed);
    };
    const last = props.rooms.length <= 1;
    return (
        <>
            <Button
                className={`${TOUCH} ${WIDE}`}
                variant="outline"
                onClick={() => setAdding(true)}
            >
                <Plus aria-hidden /> {t("floor.addRoom")}
            </Button>
            {last ? null : (
                <span className="flex shrink-0 items-center gap-1">
                    <Button
                        className={TOUCH}
                        variant="ghost"
                        size="icon"
                        disabled={index <= 0}
                        aria-label={t("floor.moveRoomBack", { name: props.room.name })}
                        title={t("floor.moveRoomBack", { name: props.room.name })}
                        onClick={() => move(-1)}
                    >
                        <ChevronLeft aria-hidden />
                    </Button>
                    <Button
                        className={TOUCH}
                        variant="ghost"
                        size="icon"
                        disabled={index >= props.rooms.length - 1}
                        aria-label={t("floor.moveRoomOn", { name: props.room.name })}
                        title={t("floor.moveRoomOn", { name: props.room.name })}
                        onClick={() => move(1)}
                    >
                        <ChevronRight aria-hidden />
                    </Button>
                </span>
            )}
            <Button
                className={`${TOUCH} ${WIDE}`}
                variant="ghost"
                aria-disabled={last}
                title={last ? t("floor.lastRoom") : undefined}
                onClick={() =>
                    last ? toast.show({ title: t("floor.lastRoom") }) : setDeleting(true)
                }
            >
                <Trash2 aria-hidden /> {t("floor.deleteRoom")}
            </Button>
            {adding ? (
                <AddRoomDialog
                    from={props.room}
                    onClose={() => setAdding(false)}
                    onAdd={(name, copy) => {
                        const id = randomUuid();
                        const tables = copy
                            ? props.room.tables.map((x) => ({
                                  ...x,
                                  id: randomUuid(),
                                  roomId: id,
                                  dirtySince: null,
                                  lastPaid: null,
                                  booking: null
                              }))
                            : [];
                        setAdding(false);
                        props.onRooms([
                            ...props.rooms,
                            { ...props.room, id, name, areaId: null, tables }
                        ]);
                        props.onPick(id);
                        unwrap(
                            () =>
                                addRoomAction({
                                    venueId: props.venueId,
                                    id,
                                    name,
                                    copyFrom: copy ? props.room.id : null
                                }),
                            t("errors.saveFailed")
                        )
                            .then(() => props.onRooms(null))
                            .catch((caught: Error) => {
                                props.onPick(props.room.id);
                                failed(caught);
                            });
                    }}
                />
            ) : null}
            {deleting ? (
                <DeleteRoomDialog
                    room={props.room}
                    busy={busyTable(props.room, props.byTable)}
                    onClose={() => setDeleting(false)}
                    onDelete={() => {
                        setDeleting(false);
                        const rest = props.rooms.filter((r) => r.id !== props.room.id);
                        props.onRooms(rest);
                        props.onPick(rest[Math.max(0, index - 1)]!.id);
                        unwrap(
                            () =>
                                deleteRoomAction({ venueId: props.venueId, roomId: props.room.id }),
                            t("errors.saveFailed")
                        )
                            .then(() => props.onRooms(null))
                            .catch((caught: Error) => {
                                props.onPick(props.room.id);
                                failed(caught);
                            });
                    }}
                />
            ) : null}
        </>
    );
}

/** The new room's name (empty to start) and whether it starts with the tables of the room on screen. */
export function AddRoomDialog(props: {
    from: RoomView | null;
    onClose: () => void;
    onAdd: (name: string, copyTables: boolean) => void;
}) {
    const t = useHospitalityT();
    const [name, setName] = useState("");
    const [copy, setCopy] = useState(false);
    const ready = roomName.safeParse(name).success;
    const canCopy = props.from !== null && props.from.tables.length > 0;
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("floor.newRoom")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (ready) props.onAdd(name.trim(), canCopy && copy);
                    }}
                >
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{`${t("floor.roomName")} *`}</span>
                        <Input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={60}
                            placeholder={t("floor.roomExample")}
                            autoFocus
                        />
                    </label>
                    {canCopy && props.from ? (
                        <label className="flex min-w-0 items-center gap-2 text-sm">
                            <Checkbox checked={copy} onChange={() => setCopy(!copy)} />
                            <span
                                className="min-w-0 truncate"
                                title={t("floor.copyTables", { name: props.from.name })}
                            >
                                {t("floor.copyTables", { name: props.from.name })}
                            </span>
                        </label>
                    ) : null}
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="ghost"
                            className={TOUCH}
                            onClick={props.onClose}
                        >
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            className={ready ? TOUCH : `${TOUCH} opacity-60`}
                            aria-disabled={!ready}
                        >
                            <Plus aria-hidden /> {t("floor.addRoom")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** Asks before deleting a room; with a table still open there is nothing to confirm, only which table. */
function DeleteRoomDialog(props: {
    room: RoomView;
    busy: string | null;
    onClose: () => void;
    onDelete: () => void;
}) {
    const t = useHospitalityT();
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="min-w-0 truncate" title={props.room.name}>
                        {t("floor.deleteRoomTitle", { name: props.room.name })}
                    </DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    {props.busy !== null ? (
                        <p className="text-sm font-medium text-danger" role="alert">
                            {t("floor.roomBusy", { table: props.busy })}
                        </p>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            {t("floor.deleteRoomBody", { count: props.room.tables.length })}
                        </p>
                    )}
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="ghost"
                            className={TOUCH}
                            onClick={props.onClose}
                        >
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="button"
                            variant="danger"
                            className={TOUCH}
                            disabled={props.busy !== null}
                            onClick={props.onDelete}
                        >
                            <Trash2 aria-hidden /> {t("floor.deleteRoom")}
                        </Button>
                    </DialogFooter>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** A venue with no room at all: a manager adds the first one here, a waiter is told to ask. */
export function NoRooms(props: {
    venueId: string;
    manager: boolean;
    onAdded: (roomId: string) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [adding, setAdding] = useState(false);
    return (
        <>
            <EmptyState
                title={t("floor.noRooms")}
                description={props.manager ? t("floor.noRoomsHint") : t("service.noFloorAsk")}
                action={
                    props.manager ? (
                        <Button className={TOUCH} onClick={() => setAdding(true)}>
                            <Plus aria-hidden /> {t("floor.addRoom")}
                        </Button>
                    ) : undefined
                }
            />
            {adding ? (
                <AddRoomDialog
                    from={null}
                    onClose={() => setAdding(false)}
                    onAdd={(name) => {
                        setAdding(false);
                        unwrap(
                            () =>
                                addRoomAction({
                                    venueId: props.venueId,
                                    id: randomUuid(),
                                    name,
                                    copyFrom: null
                                }),
                            t("errors.saveFailed")
                        )
                            .then((done) => props.onAdded(done.id))
                            .catch((caught: Error) =>
                                toast.show({ title: t("errors.saveFailed"), body: caught.message })
                            );
                    }}
                />
            ) : null}
        </>
    );
}
