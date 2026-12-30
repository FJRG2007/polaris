import * as THREE from 'three/webgpu';

// A car's front door on the driver's side (+X), made from the body's own shape: the panel in the car's paint, its
// window, the trim inside and the dark opening it leaves. A vehicle describes it with `doorShape()`; one that does not
// gets a plain sedan's in its own color.

const COLUMNS = 12;
const LOWER_ROWS = 6;
const WINDOW_ROWS = 5;
// How far off the body each layer lies, so none of them fights the paint underneath
const OPENING_OUT = 0.005;
const PANEL_OUT = 0.014;
const THICKNESS = 0.045;

/** A plain sedan's door, for a car that brings no shape of its own. */
function plainDoorShape(color = 0x8d939b) {
  return {
    front: 0.5, rear: -0.5, sill: 0.38, x: () => 0.93,
    window: () => ({ beltX: 0.9, beltY: 0.95, railX: 0.7, railY: 1.36, bulge: 0.01 }),
    material: new THREE.MeshStandardNodeMaterial({ color, roughness: 0.3, metalness: 0.3 }),
    glass: new THREE.MeshStandardNodeMaterial({ color: 0x121a22, roughness: 0.08, metalness: 0.5 })
  };
}

/** A grid over the door: `rows` points up each of its columns, given by `at(z, row)`. */
function doorGrid(shape, rows, at, offset, partId) {
  const position = [], index = [];
  for (let i = 0; i <= COLUMNS; i++) {
    const z = shape.rear + ((shape.front - shape.rear) * i) / COLUMNS;
    for (let j = 0; j <= rows; j++) {
      const [x, y] = at(z, j / rows);
      position.push(x + offset, y, z);
    }
  }
  const row = rows + 1;
  for (let i = 0; i < COLUMNS; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * row + j, b = a + row;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  const count = position.length / 3;
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  geometry.setAttribute('partId', new THREE.Float32BufferAttribute(new Float32Array(count).fill(partId), 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

const lowerAt = (shape) => (z, v) => {
  const y = shape.sill + (shape.window(z).beltY - shape.sill) * v;
  return [shape.x(z, y), y];
};

const windowAt = (shape) => (z, v) => {
  const { beltX, beltY, railX, railY, bulge } = shape.window(z);
  return [beltX + (railX - beltX) * v + bulge * 4 * v * (1 - v), beltY + (railY - beltY) * v];
};

class CarDoor {
  constructor(shape) {
    const { body = 0, window: glass = 1 } = shape.partId ?? {};
    this.group = new THREE.Group();
    this.group.name = 'CarDoor';
    this.hinge = new THREE.Group();
    const at = [shape.x(shape.front, shape.sill + 0.3), 0, shape.front];
    this.hinge.position.set(at[0], at[1], at[2]);
    // The meshes keep the car's own coordinates, which the paint is drawn from
    const panel = new THREE.Group();
    panel.position.set(-at[0], -at[1], -at[2]);
    const trimCard = new THREE.MeshStandardNodeMaterial({ color: 0x1d2025, roughness: 0.85, side: THREE.DoubleSide });
    const darkGlass = new THREE.MeshStandardNodeMaterial({ color: 0x0d141b, roughness: 0.1, metalness: 0.4, side: THREE.DoubleSide });
    const dark = new THREE.MeshStandardNodeMaterial({ color: 0x07080a, roughness: 0.95 });
    const lower = lowerAt(shape), upper = windowAt(shape);
    this.paint = new THREE.Mesh(doorGrid(shape, LOWER_ROWS, lower, PANEL_OUT, body), shape.material);
    this.pane = new THREE.Mesh(doorGrid(shape, WINDOW_ROWS, upper, PANEL_OUT, glass), shape.glass ?? shape.material);
    this.paint.castShadow = this.pane.castShadow = true;
    // The inside: the painted frame, a trim card set into it with an armrest, and the window seen from within
    const frame = doorGrid(shape, LOWER_ROWS, lower, PANEL_OUT - THICKNESS, body);
    frame.index.array.reverse();
    frame.computeVertexNormals();
    const inner = { ...shape, rear: shape.rear + 0.07, front: shape.front - 0.07 };
    const card = (z, v) => {
      const low = shape.sill + 0.08, y = low + (shape.window(z).beltY - 0.09 - low) * v;
      return [shape.x(z, y), y];
    };
    const length = shape.front - shape.rear;
    const armrest = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, length * 0.5), trimCard);
    const armY = shape.sill + (shape.window(shape.rear + length / 2).beltY - shape.sill) * 0.55;
    armrest.position.set(shape.x(shape.rear + length / 2, armY) - 0.085, armY, shape.rear + length * 0.45);
    panel.add(
      this.paint, this.pane, new THREE.Mesh(frame, shape.material), armrest,
      new THREE.Mesh(doorGrid(inner, LOWER_ROWS, card, PANEL_OUT - THICKNESS - 0.006, body), trimCard),
      new THREE.Mesh(doorGrid(shape, WINDOW_ROWS, upper, PANEL_OUT - 0.02, glass), darkGlass)
    );
    // Badges and decals that ride on the door go with it
    for (const trim of shape.trim ?? []) {
      const copy = trim.clone();
      copy.visible = true;
      copy.position.x += PANEL_OUT;
      panel.add(copy);
    }
    this.hinge.add(panel);
    this.group.add(
      this.hinge,
      new THREE.Mesh(doorGrid(shape, LOWER_ROWS, lower, OPENING_OUT, body), dark),
      new THREE.Mesh(doorGrid(shape, WINDOW_ROWS, upper, OPENING_OUT, glass), dark)
    );
    this.group.visible = false;
    this.trim = shape.trim ?? [];
  }

  /** Shows the door in place of the decals that lie where it opens, or puts them back. */
  show(shown) {
    this.group.visible = shown;
    for (const trim of this.trim) trim.visible = !shown;
  }

  /** `angle` radians open. */
  open(angle) {
    this.hinge.rotation.y = -angle;
  }

  dispose() {
    if (this.group.visible) this.show(false);
    this.group.removeFromParent();
    this.group.traverse((o) => o.geometry?.dispose());
  }
}

export { CarDoor, plainDoorShape };
