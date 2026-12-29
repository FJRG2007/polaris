// What the HUD says about a fight: the marker on the crosshair when a shot lands (white, yellow for the head, red and
// bigger for a takedown) and the arcs around it that point at whoever is hurting you, turning as you turn.

const DAMAGE_SECONDS = 1.4;
const DAMAGE_ARCS = 4;
const MARKERS = {
  hit: { color: '#fff', scale: 1, seconds: 0.16 },
  head: { color: '#ffd24a', scale: 1.2, seconds: 0.22 },
  kill: { color: '#ff3b30', scale: 1.6, seconds: 0.4 }
};

const SVG = 'http://www.w3.org/2000/svg';
/** The arc's radius from the crosshair and the angle it spans, in px and degrees. */
const ARC = { radius: 110, span: 56, size: 260 };

function svg(name, attributes) {
  const el = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
}

/** A thin curve above the crosshair, brightest in the middle and gone at both ends; rotated by its holder. */
function arcShape(index) {
  const half = (ARC.span / 2) * (Math.PI / 180);
  const x = Math.sin(half) * ARC.radius, y = -Math.cos(half) * ARC.radius;
  const id = `shooter-damage-${index}`;
  const root = svg('svg', { width: ARC.size, height: ARC.size, viewBox: `${-ARC.size / 2} ${-ARC.size / 2} ${ARC.size} ${ARC.size}` });
  root.style.cssText = `position:absolute;left:${-ARC.size / 2}px;top:${-ARC.size / 2}px;overflow:visible;`
    + 'filter:drop-shadow(0 0 3px rgba(0,0,0,.55))';
  const gradient = svg('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: -x, x2: x, y1: 0, y2: 0 });
  for (const [offset, opacity] of [[0, 0], [0.5, 1], [1, 0]]) {
    gradient.appendChild(svg('stop', { offset, 'stop-color': '#ff3b30', 'stop-opacity': opacity }));
  }
  const path = `M ${-x} ${y} A ${ARC.radius} ${ARC.radius} 0 0 1 ${x} ${y}`;
  const stroke = { d: path, fill: 'none', stroke: `url(#${id})`, 'stroke-linecap': 'round' };
  root.append(gradient, svg('path', { ...stroke, 'stroke-width': 11, opacity: 0.3 }), svg('path', { ...stroke, 'stroke-width': 4 }));
  return root;
}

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
    this.arcs = Array.from({ length: DAMAGE_ARCS }, (_, i) => {
      const el = document.createElement('div');
      el.dataset.damage = '';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;opacity:0;pointer-events:none';
      el.appendChild(arcShape(i));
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
