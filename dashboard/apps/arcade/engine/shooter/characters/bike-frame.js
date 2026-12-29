import * as THREE from 'three/webgpu';

/** Where a rider sits, holds and pedals, in the bike's own frame (metres, +Z forward): PersonRig.ride. */
const createBikeFrame = () => ({
    seat: new THREE.Vector3(0, 0.98, -0.28),
    bars: new THREE.Vector3(0, 0.98, 0.4),
    gripHalf: 0.22,
    bracket: new THREE.Vector3(0, 0.34, -0.145),
    crankLength: 0.17
});

export { createBikeFrame };
