import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

type Paint = (ink: CanvasRenderingContext2D, width: number, height: number) => void;

export const colours = { accent: "#4466f2", ink: "#3a4a78", line: "#d2daeb", paper: "#ffffff" };

/** A lathe only faces outwards when its outline runs anticlockwise, so either order is accepted. */
function outward(points: number[][]) {
  const area = points.reduce((sum, [r, y], n) => {
    const [nextR, nextY] = points[(n + 1) % points.length];
    return sum + r * nextY - nextR * y;
  }, 0);
  return area < 0 ? [...points].reverse() : points;
}

/** Materials, printed surfaces and basic shapes shared by every scene. */
export function createKit() {
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const finish = (options: THREE.MeshPhysicalMaterialParameters) => {
    const made = new THREE.MeshPhysicalMaterial(options);
    materials.push(made);
    return made;
  };
  // Porcelain and pale blue do most of the work. The accent marks the part that matters.
  const porcelain = finish({ color: 0xfbfcff, roughness: .36, clearcoat: .7, clearcoatRoughness: .25 });
  const steel = finish({ color: 0xd3daea, roughness: .24, metalness: 1 });
  const accent = finish({ color: 0x4466f2, roughness: .34, clearcoat: .8, clearcoatRoughness: .22 });
  const blade = finish({ color: 0x7b97ff, roughness: .3, metalness: .6, anisotropy: .55 });
  const white = finish({ color: 0xffffff, roughness: .5, clearcoat: .35, clearcoatRoughness: .4 });
  const mist = finish({ color: 0xdae2f5, roughness: .42, clearcoat: .4, clearcoatRoughness: .35 });
  const haze = finish({ color: 0xa9bdfb, roughness: .42, clearcoat: .4, clearcoatRoughness: .35 });
  const navy = finish({ color: 0x35457a, roughness: .42, clearcoat: .4, clearcoatRoughness: .35 });
  const glass = finish({ color: 0xdfe7ff, roughness: .06, transparent: true, opacity: .24, depthWrite: false, clearcoat: 1 });
  const mats = { porcelain, steel, accent, blade, white, mist, haze, navy, glass };

  function mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x = 0, y = 0, z = 0) {
    const item = new THREE.Mesh(geometry, mat);
    item.position.set(x, y, z);
    item.castShadow = item.receiveShadow = mat !== glass;
    parent.add(item);
    return item;
  }

  function block(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, radius = .06) {
    return mesh(parent, new RoundedBoxGeometry(w, h, d, 4, Math.min(radius, w / 2.01, h / 2.01, d / 2.01)), mat, x, y, z);
  }

  /** Turned on a lathe, with crisp edges: each corner keeps the normal of its own face. */
  function turned(parent: THREE.Object3D, points: number[][], mat: THREE.Material, segments = 96) {
    const sharp = outward(points).flatMap(([r, y]) => [new THREE.Vector2(r, y), new THREE.Vector2(r, y)]);
    return mesh(parent, new THREE.LatheGeometry(sharp, segments), mat);
  }

  /** Turned on a lathe from a smooth outline. */
  function rounded(parent: THREE.Object3D, points: number[][], mat: THREE.Material, segments = 48) {
    const outline = new THREE.SplineCurve(outward(points).map(([r, y]) => new THREE.Vector2(r, y))).getPoints(points.length * 6);
    for (const point of outline) point.x = Math.max(0, point.x);
    return mesh(parent, new THREE.LatheGeometry(outline, segments), mat);
  }

  /** A round-ended rod between two points. */
  function rod(parent: THREE.Object3D, from: [number, number, number], to: [number, number, number], radius: number, mat: THREE.Material) {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
    const item = mesh(parent, new THREE.CapsuleGeometry(radius, a.distanceTo(b), 6, 14), mat);
    item.position.copy(a).lerp(b, .5);
    item.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
    return item;
  }

  /** Raised ridges around a barrel, drawn in one call. */
  function ridges(parent: THREE.Object3D, count: number, radius: number, height: number, y: number, mat: THREE.Material) {
    const width = 2 * Math.PI * radius / count * .56;
    const set = new THREE.InstancedMesh(new THREE.BoxGeometry(width, height, .07), mat, count);
    const place = new THREE.Object3D();
    for (let n = 0; n < count; n++) {
      const turn = n * 2 * Math.PI / count;
      place.position.set(Math.sin(turn) * radius, y, Math.cos(turn) * radius);
      place.rotation.y = turn;
      place.updateMatrix();
      set.setMatrixAt(n, place.matrix);
    }
    set.receiveShadow = true;
    parent.add(set);
    return set;
  }

  /** A surface printed from a drawing, for paper, dials and faces. */
  function printed(width: number, height: number, paint: Paint, options: THREE.MeshPhysicalMaterialParameters = {}) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ink = canvas.getContext("2d");
    if (ink) paint(ink, width, height);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    textures.push(map);
    return finish({ map, roughness: .62, ...options });
  }

  return {
    ...mats, mesh, block, turned, rounded, rod, ridges, printed,
    dispose() {
      materials.forEach((item) => item.dispose());
      textures.forEach((item) => item.dispose());
    },
  };
}
export type Kit = ReturnType<typeof createKit>;

/** Softboxes in a pale blue room: clean highlights, and shadows that stay light. */
export function studioLight(renderer: THREE.WebGLRenderer) {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0xa3b0d0);
  const box = (w: number, h: number, x: number, y: number, z: number, strength: number, colour = 0xffffff) => {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(strength), side: THREE.DoubleSide }));
    panel.position.set(x, y, z);
    panel.lookAt(0, 0, 0);
    room.add(panel);
  };
  box(9, 5, -2, 8, 3, 7);
  box(1.6, 9, -8, 1, 3, 8);
  box(1.2, 8, 8, 2, 1, 5, 0xc9ccff);
  box(12, 2, 0, -1, 9, 1.6);
  box(14, 14, 0, -8, 0, .5, 0xc4d2ff);
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(room, .025);
  generator.dispose();
  room.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      node.geometry.dispose();
      node.material.dispose();
    }
  });
  return target;
}
