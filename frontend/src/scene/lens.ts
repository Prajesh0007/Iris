import * as THREE from "three";
import type { Kit } from "./kit";

const BLADES = 11;
/** The radius the shutter leaves clear when it is wide open. */
export const CLEAR = 1.36;

/**
 * One shutter blade: a crescent hinged on the barrel. Turning it about the hinge
 * swings it across the middle. These proportions leave no gap at the rim at any
 * opening, and shut completely at 0.8 radians.
 */
const HINGE = 1.8, SWEEP = 2.3, SHUT = .8;
function bladeGeometry() {
  const geometry = new THREE.BoxGeometry(1, 1, .009, 1, 72, 1);
  const points = geometry.attributes.position, normals = geometry.attributes.normal;
  const tangents = new Float32Array(points.count * 4);
  const faces = Array.from({ length: normals.count }, (_, n) => normals.getZ(n));
  for (let n = 0; n < points.count; n++) {
    const along = points.getY(n) + .5;
    const angle = -.12 + (SWEEP + .12) * along;
    // The free end is rounded off, so nothing catches as the blades slide.
    const end = Math.max(0, (along - .86) / .14);
    const inner = CLEAR + (2.02 - CLEAR) * (1 - Math.sqrt(1 - end * end * .94));
    const radius = points.getX(n) < 0 ? inner : 2.02;
    // Each blade climbs along its length, so it passes over one neighbour and under the other.
    points.setXYZ(n, Math.cos(angle) * radius, Math.sin(angle) * radius, points.getZ(n) + .07 * angle);
  }
  geometry.computeVertexNormals();
  // The broad faces take their exact slope, so light runs along a blade without ribbing.
  for (let n = 0; n < points.count; n++) if (faces[n]) {
    const x = points.getX(n), y = points.getY(n), slope = .07 / (x * x + y * y);
    const normal = new THREE.Vector3(y * slope, -x * slope, 1).normalize().multiplyScalar(faces[n]);
    normals.setXYZ(n, normal.x, normal.y, normal.z);
  }
  // Brushed along the blade, following its curve.
  for (let n = 0; n < points.count; n++) {
    const reach = Math.hypot(points.getX(n), points.getY(n));
    tangents.set([-points.getY(n) / reach, points.getX(n) / reach, 0, 1], n * 4);
  }
  geometry.setAttribute("tangent", new THREE.BufferAttribute(tangents, 4));
  return geometry;
}

/** Eleven blades that open and shut together. 0 is wide open and 1 is shut. */
export function shutter(kit: Kit, parent: THREE.Object3D, mat: THREE.Material) {
  const geometry = bladeGeometry();
  const hinges: THREE.Group[] = [];
  for (let n = 0; n < BLADES; n++) {
    const seat = new THREE.Group();
    seat.rotation.z = n * 2 * Math.PI / BLADES;
    const hinge = new THREE.Group();
    hinge.position.x = HINGE;
    hinge.rotation.x = -.05;
    kit.mesh(hinge, geometry, mat, -HINGE);
    seat.add(hinge);
    parent.add(seat);
    hinges.push(hinge);
  }
  return (closed: number) => hinges.forEach((hinge) => { hinge.rotation.z = closed * SHUT; });
}

/** The front ring is engraved as a score dial, 0 to 100. */
function dial(ink: CanvasRenderingContext2D, size: number) {
  const scale = size / 4.08;
  ink.translate(size / 2, size / 2);
  ink.lineCap = "round";
  ink.textAlign = "center";
  ink.textBaseline = "middle";
  ink.font = `600 ${.15 * scale}px "Atkinson Hyperlegible Next Variable", sans-serif`;
  for (let n = 0; n < 100; n++) {
    ink.save();
    ink.rotate(n * Math.PI / 50);
    const tens = n % 10 === 0;
    ink.strokeStyle = ink.fillStyle = n ? tens ? "#3a4a78" : "#97a4c4" : "#3453d8";
    ink.lineWidth = (tens ? .022 : .011) * scale;
    ink.beginPath();
    ink.moveTo(0, -1.985 * scale);
    ink.lineTo(0, -(tens ? 1.925 : n % 5 ? 1.95 : 1.935) * scale);
    ink.stroke();
    if (tens) ink.fillText(String(n || 100), 0, -1.82 * scale);
    ink.restore();
  }
}

/** A lens facing the viewer, with a working shutter. */
export function lens(kit: Kit) {
  const group = new THREE.Group();
  const barrel = new THREE.Group();
  barrel.rotation.x = Math.PI / 2;
  group.add(barrel);
  // One closed outline: front ring, grip, mount, then the bore and the pocket the blades run in.
  kit.turned(barrel, [
    [1.62, .13], [1.66, .30], [1.70, .335], [2.03, .335], [2.08, .285], [2.08, .17], [2.19, .13], [2.22, .09],
    [2.22, -.60], [2.18, -.65], [2.18, -.80], [2.27, -.84], [2.27, -1.02], [2.22, -1.07], [1.72, -1.07], [1.62, -.97],
    [1.62, -.18], [2.16, -.18], [2.16, .13], [1.62, .13],
  ], kit.porcelain, 144);
  kit.ridges(barrel, 116, 2.235, .56, -.25, kit.porcelain);
  kit.turned(barrel, [[2.08, .27], [2.115, .255], [2.115, .20], [2.08, .185]], kit.steel, 144);
  kit.turned(barrel, [[2.18, -.69], [2.215, -.70], [2.215, -.75], [2.18, -.76]], kit.accent, 144);
  const face = kit.mesh(group, new THREE.RingGeometry(1.70, 2.03, 144), kit.printed(1400, 1400, dial, { transparent: true, roughness: .5 }), 0, 0, .338);
  face.castShadow = false;
  const blades = new THREE.Group();
  blades.position.z = -.10;
  group.add(blades);
  return { group, shut: shutter(kit, blades, kit.blade) };
}
