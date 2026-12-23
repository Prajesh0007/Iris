import * as THREE from "three";
import { colours, type Kit } from "./kit";

type Ink = CanvasRenderingContext2D;
const bar = (ink: Ink, colour: string, x: number, y: number, w: number, h: number) => {
  ink.fillStyle = colour;
  ink.beginPath();
  ink.roundRect(x, y, w, h, h / 2);
  ink.fill();
};
function answers(ink: Ink, w: number, h: number) {
  ink.fillStyle = colours.paper;
  ink.fillRect(0, 0, w, h);
  bar(ink, colours.ink, 46, 54, w * .52, 24);
  bar(ink, colours.line, 46, 96, w * .34, 12);
  [0, 1, 2, 3].forEach((n) => {
    const y = 176 + n * 92, chosen = n === 1;
    ink.lineWidth = 7;
    ink.strokeStyle = chosen ? colours.accent : "#a3a3b3";
    ink.beginPath();
    ink.arc(68, y, 19, 0, 7);
    ink.stroke();
    if (chosen) {
      ink.fillStyle = colours.accent;
      ink.beginPath();
      ink.arc(68, y, 10, 0, 7);
      ink.fill();
    }
    bar(ink, chosen ? colours.ink : colours.line, 112, y - 18, w * (.56 - n * .05), 13);
    bar(ink, colours.line, 112, y + 8, w * (.36 + n * .04), 13);
  });
}
function essay(ink: Ink, w: number, h: number) {
  ink.fillStyle = colours.paper;
  ink.fillRect(0, 0, w, h);
  bar(ink, colours.ink, 46, 54, w * .6, 24);
  [.8, .74, .78, .5, 0, .8, .7, .76, .42].forEach((length, n) => length && bar(ink, colours.line, 46, 122 + n * 40, w * length, 13));
  bar(ink, colours.accent, 46, 122 + 5 * 40 + 23, w * .8, 6);
}

export function sheet(kit: Kit, parent: THREE.Object3D, kind: "answers" | "essay" = "answers", curl = .12) {
  const w = 1.5, h = 1.95;
  const geometry = new THREE.BoxGeometry(w, h, .014, 1, 26, 1);
  const points = geometry.attributes.position;
  // Paper never lies quite flat: the lower edge lifts.
  for (let n = 0; n < points.count; n++) points.setZ(n, points.getZ(n) + curl * Math.pow(Math.max(0, .35 - points.getY(n) / h), 2.4));
  geometry.computeVertexNormals();
  const face = kit.printed(480, 620, kind === "answers" ? answers : essay);
  return kit.mesh(parent, geometry, [kit.white, kit.white, kit.white, kit.white, face, kit.white]);
}

export function clipboard(kit: Kit, parent: THREE.Object3D, kind: "answers" | "essay" = "answers") {
  const group = new THREE.Group();
  kit.block(group, 1.74, 2.26, .09, 0, 0, -.07, kit.graphite, .045);
  const under = sheet(kit, group, "essay", .05);
  under.position.set(.03, -.075, -.012);
  under.rotation.z = -.022;
  sheet(kit, group, kind).position.set(0, -.07, .012);
  kit.block(group, .74, .17, .09, 0, .96, .04, kit.steel, .04);
  kit.block(group, .30, .20, .07, 0, 1.08, .03, kit.steel, .034);
  parent.add(group);
  return group;
}

export function clock(kit: Kit, parent: THREE.Object3D, size = 1) {
  const group = new THREE.Group();
  const body = new THREE.Group();
  body.rotation.x = Math.PI / 2;
  group.add(body);
  kit.turned(body, [[0, -.13], [.52, -.13], [.60, -.07], [.62, .06], [.60, .12], [.545, .135], [.535, .06], [0, .06]], kit.accent, 72);
  const face = kit.printed(360, 360, (ink, w) => {
    ink.fillStyle = colours.paper;
    ink.fillRect(0, 0, w, w);
    ink.translate(w / 2, w / 2);
    ink.lineCap = "round";
    ink.strokeStyle = colours.ink;
    for (let n = 0; n < 12; n++) {
      ink.lineWidth = n % 3 ? 6 : 11;
      ink.beginPath();
      ink.moveTo(0, -w * .43);
      ink.lineTo(0, -w * (n % 3 ? .39 : .36));
      ink.stroke();
      ink.rotate(Math.PI / 6);
    }
  });
  kit.mesh(group, new THREE.CircleGeometry(.535, 64), face, 0, 0, .064);
  kit.rod(group, [0, -.05, .092], [0, .33, .092], .021, kit.graphite);
  kit.rod(group, [0, 0, .112], [.21, -.12, .112], .026, kit.graphite);
  const cap = kit.mesh(group, new THREE.CylinderGeometry(.05, .05, .05, 24), kit.accent, 0, 0, .11);
  cap.rotation.x = Math.PI / 2;
  const dome = kit.mesh(group, new THREE.SphereGeometry(1.2, 40, 12, 0, Math.PI * 2, 0, .46), kit.glass, 0, 0, -.94);
  dome.rotation.x = Math.PI / 2;
  group.scale.setScalar(size);
  parent.add(group);
  return group;
}

export function tick(kit: Kit, parent: THREE.Object3D, size = 1) {
  const group = new THREE.Group();
  const puck = kit.turned(group, [[0, -.09], [.38, -.09], [.43, -.05], [.44, .04], [.40, .09], [.34, .095], [.33, .065], [0, .065]], kit.white, 64);
  puck.rotation.x = Math.PI / 2;
  kit.rod(group, [-.15, 0, .10], [-.04, -.12, .10], .036, kit.accent);
  kit.rod(group, [-.04, -.12, .10], [.17, .13, .10], .036, kit.accent);
  group.scale.setScalar(size);
  parent.add(group);
  return group;
}

export function book(kit: Kit, parent: THREE.Object3D, cover: THREE.Material, width = 2.3, ribbon = false) {
  const group = new THREE.Group();
  const deep = 1.5;
  kit.block(group, width - .10, .23, deep - .12, .03, 0, 0, kit.white, .02);
  for (let n = 0; n < 3; n++) kit.block(group, width - .2, .014, .02, .05, -.055 + n * .055, (deep - .12) / 2, kit.mist, .004).castShadow = false;
  kit.block(group, width, .045, deep, 0, .137, 0, cover, .022);
  kit.block(group, width, .045, deep, 0, -.137, 0, cover, .022);
  const spine = kit.mesh(group, new THREE.CylinderGeometry(.159, .159, deep, 28, 1, false, Math.PI, Math.PI), cover, -width / 2 + .02, 0, 0);
  spine.rotation.x = Math.PI / 2;
  spine.scale.x = .62;
  for (const z of [-.46, .46]) kit.block(group, .02, .2, .05, -width / 2 - .08, 0, z, kit.steel, .008);
  if (ribbon) kit.block(group, .10, .012, .34, width / 2 - .42, -.02, deep / 2 + .06, kit.accent, .005);
  parent.add(group);
  return group;
}

export function bubble(kit: Kit, parent: THREE.Object3D, mat: THREE.Material, marks: THREE.Material, reply = false) {
  const group = new THREE.Group();
  const w = .92, h = .56, r = .32;
  const shape = new THREE.Shape();
  shape.moveTo(-w + r, h);
  shape.lineTo(w - r, h);
  shape.quadraticCurveTo(w, h, w, h - r);
  shape.lineTo(w, -h + r);
  shape.quadraticCurveTo(w, -h, w - r, -h);
  shape.lineTo(-.24, -h);
  shape.quadraticCurveTo(-.42, -h - .30, -.76, -h - .34);
  shape.quadraticCurveTo(-.60, -h - .16, -.62, -h + .02);
  shape.quadraticCurveTo(-w, -h + .04, -w, -h + r + .06);
  shape.lineTo(-w, h - r);
  shape.quadraticCurveTo(-w, h, -w + r, h);
  const body = kit.mesh(group, new THREE.ExtrudeGeometry(shape, { depth: .10, bevelEnabled: true, bevelSize: .07, bevelThickness: .08, bevelSegments: 7, curveSegments: 14 }), mat, 0, 0, -.05);
  if (reply) {
    // A reply faces the other way.
    body.rotation.y = Math.PI;
    body.position.z = .05;
    [-.34, 0, .34].forEach((x) => kit.mesh(group, new THREE.SphereGeometry(.095, 28, 20), marks, x, 0, .13));
  } else {
    kit.rod(group, [-.52, .16, .13], [.50, .16, .13], .042, marks);
    kit.rod(group, [-.52, -.14, .13], [.14, -.14, .13], .042, marks);
  }
  parent.add(group);
  return group;
}

export function person(kit: Kit, parent: THREE.Object3D, mat: THREE.Material, size = 1) {
  const group = new THREE.Group();
  kit.turned(group, [[0, 0], [.46, 0], [.48, .03], [.48, .07], [.45, .10], [0, .10]], kit.graphite, 48);
  kit.rounded(group, [[.42, .10], [.43, .32], [.40, .62], [.28, .84], [.12, .94], [0, .96]], mat);
  kit.mesh(group, new THREE.SphereGeometry(.255, 36, 28), mat, 0, 1.18, 0);
  group.scale.setScalar(size);
  parent.add(group);
  return group;
}

export function bell(kit: Kit, parent: THREE.Object3D, mat: THREE.Material) {
  const group = new THREE.Group();
  kit.rounded(group, [[0, .74], [.20, .71], [.36, .54], [.42, .22], [.47, -.14], [.60, -.42], [.80, -.58]], mat, 72);
  const lip = kit.mesh(group, new THREE.TorusGeometry(.80, .045, 16, 72), mat, 0, -.58, 0);
  lip.rotation.x = Math.PI / 2;
  kit.mesh(group, new THREE.TorusGeometry(.13, .042, 14, 36), kit.steel, 0, .86, 0);
  kit.mesh(group, new THREE.SphereGeometry(.17, 28, 20), kit.steel, 0, -.66, 0);
  parent.add(group);
  return group;
}

export function calendar(kit: Kit, parent: THREE.Object3D) {
  const group = new THREE.Group();
  const face = kit.printed(640, 520, (ink, w, h) => {
    ink.fillStyle = colours.paper;
    ink.fillRect(0, 0, w, h);
    ink.fillStyle = colours.ink;
    ink.fillRect(0, 0, w, 112);
    bar(ink, "#ffffff", 44, 48, 210, 22);
    for (let day = 0; day < 28; day++) bar(ink, day % 7 > 4 ? "#dcdce5" : colours.line, 48 + (day % 7) * 81, 162 + Math.floor(day / 7) * 88, 56, 56);
  });
  const page = kit.mesh(group, new THREE.BoxGeometry(2.3, 1.87, .10), [kit.white, kit.white, kit.graphite, kit.white, face, kit.white], 0, .02, 0);
  page.rotation.x = -.16;
  const today = kit.block(page, .24, .24, .10, -1.15 + (48 + 28 + 3 * 81) / 640 * 2.3, .935 - (162 + 28 + 88) / 520 * 1.87, .07, kit.accent, .06);
  today.rotation.z = .02;
  const stand = kit.block(group, 2.3, 1.85, .07, 0, -.02, -.42, kit.graphite, .03);
  stand.rotation.x = .24;
  for (const x of [-.8, -.4, 0, .4, .8]) {
    const loop = kit.mesh(group, new THREE.TorusGeometry(.13, .024, 10, 30), kit.steel, x, .97, -.17);
    loop.rotation.y = Math.PI / 2;
  }
  parent.add(group);
  return group;
}

export function notebook(kit: Kit, parent: THREE.Object3D) {
  const group = new THREE.Group();
  const deep = 1.9;
  for (const side of [-1, 1]) {
    const half = new THREE.Group();
    half.scale.x = side;
    const outline = new THREE.Shape();
    outline.moveTo(0, .02);
    outline.bezierCurveTo(.16, .30, .62, .26, 1.34, .09);
    outline.lineTo(1.34, .02);
    outline.lineTo(0, -.02);
    kit.mesh(half, new THREE.ExtrudeGeometry(outline, { depth: deep, bevelEnabled: false, curveSegments: 28 }), kit.white, 0, 0, -deep / 2);
    kit.block(half, 1.42, .05, deep + .1, .71, -.015, 0, kit.accent, .024);
    for (let n = 0; n < 6; n++) {
      const z = -.66 + n * .25, long = n === 0 ? .62 : n % 2 ? 1.12 : .98;
      const line = new THREE.QuadraticBezierCurve3(new THREE.Vector3(.24, .228, z), new THREE.Vector3(.56, .248, z), new THREE.Vector3(long, .165 + (1.12 - long) * .16, z));
      kit.mesh(half, new THREE.TubeGeometry(line, 12, n === 0 ? .02 : .011, 6), n === 0 ? kit.graphite : kit.mist).castShadow = false;
    }
    group.add(half);
  }
  parent.add(group);
  return group;
}

export function pen(kit: Kit, parent: THREE.Object3D) {
  const group = new THREE.Group();
  kit.turned(group, [[0, -.80], [.012, -.79], [.035, -.66], [.075, -.50], [.085, -.44]], kit.steel, 28);
  kit.turned(group, [[.085, -.44], [.095, -.40], [.095, .62], [.08, .68], [0, .68]], kit.graphite, 28);
  kit.turned(group, [[.095, .22], [.108, .23], [.108, .29], [.095, .30]], kit.accent, 28);
  kit.rod(group, [.12, .30, 0], [.12, .60, 0], .016, kit.steel);
  parent.add(group);
  return group;
}

export function shield(kit: Kit, parent: THREE.Object3D) {
  const group = new THREE.Group();
  const outline = (s: number) => {
    const shape = new THREE.Shape();
    shape.moveTo(0, 1.12 * s);
    shape.bezierCurveTo(.42 * s, .88 * s, .72 * s, .82 * s, s, .82 * s);
    shape.bezierCurveTo(1.05 * s, -.18 * s, .66 * s, -.84 * s, 0, -1.18 * s);
    shape.bezierCurveTo(-.66 * s, -.84 * s, -1.05 * s, -.18 * s, -s, .82 * s);
    shape.bezierCurveTo(-.72 * s, .82 * s, -.42 * s, .88 * s, 0, 1.12 * s);
    return shape;
  };
  const cut = (s: number, depth: number, mat: THREE.Material, z: number) => kit.mesh(group, new THREE.ExtrudeGeometry(outline(s), { depth, bevelEnabled: true, bevelSize: .05, bevelThickness: .05, bevelSegments: 6, curveSegments: 28 }), mat, 0, 0, z);
  cut(1, .16, kit.graphite, -.16);
  cut(.84, .05, kit.accent, .05);
  kit.rod(group, [-.34, -.02, .19], [-.09, -.29, .19], .075, kit.white);
  kit.rod(group, [-.09, -.29, .19], [.38, .28, .19], .075, kit.white);
  parent.add(group);
  return group;
}

/** Real scores, oldest to newest. Each glass is 100% tall and filled to the score. */
export function scores(kit: Kit, parent: THREE.Object3D, values: number[]) {
  const full = 2.3, step = .64, start = -(values.length - 1) * step / 2;
  values.forEach((value, n) => {
    const height = Math.max(.08, full * Math.min(100, value) / 100), x = start + n * step;
    kit.block(parent, .38, height, .38, x, height / 2, 0, n === values.length - 1 ? kit.accent : kit.mist, .06);
    kit.block(parent, .47, full + .06, .47, x, full / 2 + .02, 0, kit.glass, .09);
  });
}
