// The vehicles of a shared world that somebody has touched, one entry per id, with who sits where (seat 0 drives).
// The host owns it; everybody else holds a copy of what the host says. Pure.

const MAX_VEHICLES = 256;

const clamp = (value) => Math.max(0, Math.min(100, value));

export class VehicleTable {
  /** @param {(mode: string) => number} seatsOf how many seats a kind of vehicle has */
  constructor(seatsOf) {
    this.seatsOf = seatsOf;
    this.entries = new Map();
  }

  get(id) {
    return this.entries.get(id) ?? null;
  }

  /** Where `who` sits: { vehicle, seat } or null. */
  seatOf(who) {
    for (const vehicle of this.entries.values()) {
      const seat = vehicle.seats.indexOf(who);
      if (seat >= 0) return { vehicle, seat };
    }
    return null;
  }

  /** The entry of this id, made the first time it is asked about; null once the table is full. */
  ensure({ id, mode, x, y, z, heading, look, condition }) {
    const known = this.entries.get(id);
    if (known) return known;
    if (this.entries.size >= MAX_VEHICLES) return null;
    const vehicle = {
      id, mode, x, y, z, heading, look: look ?? undefined, condition: condition == null ? undefined : clamp(condition),
      seats: Array(this.seatsOf(mode)).fill(null), gone: false
    };
    this.entries.set(id, vehicle);
    return vehicle;
  }

  /** The host's word about one vehicle, as it stands. */
  mirror(vehicle) {
    this.entries.set(vehicle.id, { ...vehicle, seats: [...vehicle.seats] });
  }

  /** Puts it where its driver says it is. */
  place(vehicle, { x, y, z, heading, condition }) {
    Object.assign(vehicle, { x, y, z, heading });
    if (condition != null) vehicle.condition = clamp(condition);
  }

  /**
   * Applies one player's request. Returns the vehicles to tell everybody about: a refused one is among them, so whoever
   * asked sees who really sits there.
   */
  apply(who, request) {
    const { op, id } = request;
    const vehicle = this.ensure(request);
    if (!vehicle) return [];
    const changed = new Set([vehicle]);
    const seat = vehicle.seats.indexOf(who);
    if (op === 'board') {
      // Nobody sits in two vehicles
      const before = this.seatOf(who);
      if (before && before.vehicle.id !== id) {
        before.vehicle.seats[before.seat] = null;
        changed.add(before.vehicle);
      }
      const free = vehicle.seats.indexOf(null);
      if (seat < 0 && free >= 0 && !vehicle.gone) {
        vehicle.seats[free] = who;
        if (free === 0) this.place(vehicle, request);
      }
    } else if (op === 'leave') {
      if (seat === 0) this.place(vehicle, request);
      if (seat >= 0) vehicle.seats[seat] = null;
    } else if (op === 'switch') {
      const count = vehicle.seats.length;
      for (let step = 1; seat >= 0 && step < count; step++) {
        const next = (seat + step) % count;
        if (vehicle.seats[next] !== null) continue;
        if (seat === 0) this.place(vehicle, request);
        vehicle.seats[seat] = null;
        vehicle.seats[next] = who;
        break;
      }
    } else if (op === 'hurt') {
      vehicle.condition = clamp((vehicle.condition ?? 100) - clamp(request.amount ?? 0));
    } else if (op === 'wreck' && (seat === 0 || vehicle.seats[0] === null)) {
      vehicle.gone = true;
      vehicle.seats.fill(null);
    }
    return [...changed];
  }

  /** Whoever left the session leaves their seat. Returns the vehicles that changed. */
  drop(who, pose = null) {
    const at = this.seatOf(who);
    if (!at) return [];
    at.vehicle.seats[at.seat] = null;
    if (at.seat === 0 && pose) this.place(at.vehicle, pose);
    return [at.vehicle];
  }
}
