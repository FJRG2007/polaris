// The floating numbers a hit leaves where it landed: white on the body or a limb, orange on the head, bigger for a
// critical. Positions are in the world; the HUD projects them (ui/combat-hud.js). Pure, so it is tested as data.

const DAMAGE_NUMBER = Object.freeze({
  seconds: 0.9,   // how long one stays
  rise: 0.7,      // metres it floats up over that time
  merge: 0.05,    // pellets of one blast on one target make one number
  limit: 24
});

function createDamageNumbers() {
  return [];
}

/** Adds what `target` took at `point`. */
function addDamageNumber(numbers, { target, point, amount, head = false, critical = false }, time) {
  if (!(amount > 0)) return;
  const last = numbers.findLast((n) => n.target === target && time - n.born <= DAMAGE_NUMBER.merge);
  if (last) {
    last.amount += amount;
    last.head ||= head;
    last.critical ||= critical;
    return;
  }
  numbers.push({ target, x: point.x, y: point.y, z: point.z, amount, head, critical, born: time });
  if (numbers.length > DAMAGE_NUMBER.limit) numbers.shift();
}

/** Drops the ones that have faded out and says how the rest look now. */
function liveDamageNumbers(numbers, time) {
  while (numbers.length && time - numbers[0].born >= DAMAGE_NUMBER.seconds) numbers.shift();
  return numbers.map((n) => {
    const age = Math.max(0, time - n.born) / DAMAGE_NUMBER.seconds;
    return {
      x: n.x, y: n.y + DAMAGE_NUMBER.rise * age, z: n.z,
      amount: Math.max(1, Math.round(n.amount)),
      color: n.head ? '#ffb020' : '#fff',
      size: n.critical ? 30 : n.head ? 24 : 19,
      opacity: age < 0.6 ? 1 : Math.max(0, (1 - age) / 0.4)
    };
  });
}

export { DAMAGE_NUMBER, addDamageNumber, createDamageNumbers, liveDamageNumbers };
