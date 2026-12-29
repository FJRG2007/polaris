// What the HUD says about a fight: the marker on the crosshair when a shot lands (white, yellow for the head, red and
// bigger for a takedown) and the arcs around it that point at whoever is hurting you, turning as you turn.

const DAMAGE_SECONDS = 1.4;
const DAMAGE_ARCS = 4;
const MARKERS = {
  hit: { color: '#fff', scale: 1, seconds: 0.16 },
  head: { color: '#ffd24a', scale: 1.2, seconds: 0.22 },
  kill: { color: '#ff3b30', scale: 1.6, seconds: 0.4 }
};

/**
 * The angle from where the view looks to `source`, seen from `from`: 0 ahead, positive to the right, in radians.
 * `forward` is the view's direction, flattened here.
 */
function bearing(forward, from, source) {
  const dx = source.x - from.x, dz = source.z - from.z;
  return Math.atan2(-dx * forward.z + dz * forward.x, dx * forward.x + dz * forward.z);
}

class CombatFeedback {
  /** @param {HTMLElement} root the HUD  @param {HTMLElement} marker the crosshair's hit marker */
  constructor(root, marker) {
    this.marker = marker;
    this.markerUntil = 0;
    this.markerKind = null;
    this.arcs = Array.from({ length: DAMAGE_ARCS }, () => {
      const el = document.createElement('div');
      el.dataset.damage = '';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;opacity:0';
      const wedge = document.createElement('span');
      wedge.style.cssText = 'position:absolute;left:-90px;top:-210px;width:180px;height:60px;'
        + 'background:radial-gradient(ellipse at 50% 100%,rgba(255,40,30,.95),rgba(255,40,30,0) 70%)';
      el.appendChild(wedge);
      root.appendChild(el);
      return { el, source: { x: 0, z: 0 }, until: 0 };
    });
    this.arcIndex = 0;
  }

  hit(kind, time) {
    const style = MARKERS[kind];
    this.markerKind = kind;
    this.markerUntil = time + style.seconds;
    this.marker.style.opacity = '1';
    this.marker.style.color = style.color;
    this.marker.style.transform = `scale(${style.scale})`;
  }

  /** Damage from `source`; the same shooter keeps one arc. */
  damage(source, time) {
    let arc = this.arcs.find((a) => a.until > time && Math.hypot(a.source.x - source.x, a.source.z - source.z) < 2);
    arc ??= this.arcs[this.arcIndex++ % this.arcs.length];
    arc.source.x = source.x;
    arc.source.z = source.z;
    arc.until = time + DAMAGE_SECONDS;
  }

  update(time, forward, player) {
    if (this.markerKind && time > this.markerUntil) {
      this.markerKind = null;
      this.marker.style.opacity = '0';
    }
    for (const arc of this.arcs) {
      const left = arc.until - time;
      if (left <= 0) {
        if (arc.el.style.opacity !== '0') arc.el.style.opacity = '0';
        continue;
      }
      arc.el.style.opacity = String(Math.min(1, left / (DAMAGE_SECONDS * 0.6)));
      arc.el.style.transform = `rotate(${bearing(forward, player, arc.source)}rad)`;
    }
  }

  reset() {
    this.markerUntil = 0;
    for (const arc of this.arcs) arc.until = 0;
  }
}

export { CombatFeedback, DAMAGE_SECONDS, bearing };
