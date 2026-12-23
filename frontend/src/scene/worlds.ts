import * as THREE from "three";
import type { Page } from "../pages";
import type { Kit } from "./kit";
import { lens, shutter } from "./lens";
import { bell, book, bubble, calendar, clipboard, clock, notebook, pen, person, scores, sheet, shield, tick } from "./objects";

export type SceneKind = "journey" | "welcome" | Page;
const { lerp, smoothstep } = THREE.MathUtils;

export type World = {
  root: THREE.Group;
  /** out runs from 0 (put away) to 1 (on show). stage is the position in the landing story. */
  pose(state: { out: number; stage: number; turn: number }): void;
};

/** Bring something through the lens, but only once the shutter has cleared its path. */
function present(part: THREE.Object3D, out: number) {
  const along = smoothstep(out, .12, 1);
  part.visible = along > .005;
  part.position.z = lerp(-1.7, .85, along);
  part.scale.setScalar(lerp(.3, 1, along * along));
}
const shutterAt = (out: number) => 1 - smoothstep(out, 0, .55);

function welcome(kit: Kit): World {
  const root = new THREE.Group();
  const { group, shut } = lens(kit);
  const view = new THREE.Group();
  root.add(group, view);
  const page = sheet(kit, view, "answers", .5);
  page.position.set(-.08, .04, 0);
  page.rotation.set(-.08, .16, -.13);
  const timer = clock(kit, view, .68);
  timer.position.set(.84, -.70, .55);
  timer.rotation.set(-.05, .1, .1);
  const done = tick(kit, view, .74);
  done.position.set(-.90, .72, .40);
  done.rotation.set(.05, .25, .06);
  return {
    root,
    pose({ out, turn }) {
      shut(shutterAt(out));
      present(view, out);
      view.rotation.y = turn * .5;
      group.rotation.z = -turn * .35;
    },
  };
}

function journey(kit: Kit): World {
  const root = new THREE.Group();
  const { group, shut } = lens(kit);
  root.add(group);
  const exam = new THREE.Group(), talk = new THREE.Group(), day = new THREE.Group();
  const board = clipboard(kit, exam);
  board.scale.setScalar(.84);
  board.position.set(-.16, .04, 0);
  board.rotation.set(-.05, .1, .07);
  const timer = clock(kit, exam, .72);
  timer.position.set(.86, -.64, .5);
  timer.rotation.y = -.12;
  const asked = bubble(kit, talk, kit.accent, kit.white);
  asked.position.set(-.30, .44, -.05);
  asked.rotation.set(0, .12, .06);
  const said = bubble(kit, talk, kit.white, kit.navy, true);
  said.position.set(.36, -.50, .5);
  said.rotation.set(0, -.12, -.05);
  day.rotation.x = .3;
  for (const [y, cover, turn, width] of [[-.92, kit.haze, .12, 2.0], [-.59, kit.mist, -.16, 1.84]] as const) {
    const volume = book(kit, day, cover, width, y > -.8);
    volume.position.y = y;
    volume.rotation.y = turn;
  }
  const ringing = bell(kit, day, kit.accent);
  ringing.scale.setScalar(.88);
  ringing.position.y = .14;
  const parts = [exam, talk, day];
  root.add(...parts);
  return {
    root,
    pose({ stage }) {
      // The shutter closes on one subject and opens on the next.
      const at = THREE.MathUtils.clamp(Math.round(stage), 0, parts.length - 1);
      const away = stage - at, out = 1 - smoothstep(Math.abs(away), .14, .5);
      shut(shutterAt(out));
      parts.forEach((part, n) => {
        if (n === at) present(part, out);
        else part.visible = false;
        part.rotation.y = (n - stage) * 1.3;
      });
      group.rotation.z = -stage * .55;
      root.rotation.y = lerp(-.42, .42, stage / (parts.length - 1));
    },
  };
}

/** Every page's object stands on the same lens, laid flat with its shutter as the table. */
function onStand(kit: Kit, object: THREE.Group): World {
  const root = new THREE.Group();
  root.position.y = -1.18;
  const stand = new THREE.Group();
  stand.scale.set(.88, .8, .88);
  root.add(stand);
  kit.turned(stand, [
    [1.42, -.02], [1.45, .03], [1.87, .03], [1.92, -.02], [1.92, -.09], [1.98, -.12], [1.98, -.43], [2.05, -.47], [2.05, -.57],
    [1.42, -.57], [1.42, -.22], [1.86, -.22], [1.86, -.02], [1.42, -.02],
  ], kit.porcelain);
  kit.ridges(stand, 84, 1.99, .24, -.275, kit.porcelain);
  kit.turned(stand, [[2.05, -.49], [2.075, -.50], [2.075, -.54], [2.05, -.55]], kit.accent);
  kit.turned(stand, [[1.92, -.03], [1.945, -.035], [1.945, -.07], [1.92, -.075]], kit.steel);
  const table = new THREE.Group();
  table.rotation.x = -Math.PI / 2;
  table.position.y = -.13;
  // Flattened, so the shut blades stay below the ring around them.
  table.scale.set(.86, .86, .42);
  stand.add(table);
  root.add(object);
  const shut = shutter(kit, table, kit.haze);
  return {
    root,
    pose({ out, turn }) {
      const rise = smoothstep(out, .15, .9);
      shut(1 - smoothstep(out, 0, .3) * (1 - smoothstep(out, .8, 1)));
      object.visible = rise > .005;
      // Small enough at first to fit inside the stand.
      object.position.y = lerp(-.42, -.03, rise);
      object.scale.setScalar(lerp(.1, 1, rise));
      object.rotation.y = (1 - rise) * -1.6 + turn;
    },
  };
}

function pageObject(kit: Kit, kind: Page, values: number[]) {
  const object = new THREE.Group();
  switch (kind) {
    case "Exams":
    case "Assignments": {
      const board = clipboard(kit, object, kind === "Exams" ? "answers" : "essay");
      board.position.set(-.25, 1.22, -.15);
      board.rotation.set(-.14, .06, .03);
      const beside = kind === "Exams" ? clock(kit, object, .86) : tick(kit, object, 1.05);
      beside.position.set(1.0, .55, .62);
      beside.rotation.y = .12;
      break;
    }
    case "Interviews": {
      const asked = bubble(kit, object, kit.accent, kit.white);
      asked.position.set(-.42, 1.66, -.2);
      const said = bubble(kit, object, kit.white, kit.navy, true);
      said.position.set(.44, .92, .5);
      break;
    }
    case "Grades":
    case "Results": {
      const tops = [.95, 1.5, 2.1];
      tops.forEach((height, n) => kit.block(object, .56, height, .56, -.82 + n * .82, height / 2, 0, [kit.mist, kit.haze, kit.accent][n], .09));
      tops.slice(1).forEach((height, n) => kit.rod(object, [-.82 + n * .82, tops[n] + .22, 0], [n * .82, height + .22, 0], .035, kit.steel));
      tops.forEach((height, n) => kit.mesh(object, new THREE.SphereGeometry(.09, 24, 18), kit.steel, -.82 + n * .82, height + .22, 0));
      break;
    }
    case "Library": {
      ([[kit.haze, .10, 2.05], [kit.mist, -.14, 1.9], [kit.accent, .07, 1.75]] as const).forEach(([cover, turn, width], n) => {
        const volume = book(kit, object, cover, width, n === 1);
        volume.position.set(-.12, .17 + n * .325, 0);
        volume.rotation.y = turn;
      });
      const upright = book(kit, object, kit.white, 1.15);
      upright.position.set(.1, 1.57, -.05);
      upright.rotation.set(0, -.5, Math.PI / 2);
      break;
    }
    case "Notebook": {
      notebook(kit, object).position.y = .08;
      const writing = pen(kit, object);
      writing.position.set(.92, 1.02, .30);
      writing.rotation.set(.18, 0, -.52);
      break;
    }
    case "Account":
      shield(kit, object).position.y = 1.32;
      break;
    case "Timetable":
    case "Calendar":
      calendar(kit, object).position.y = .98;
      break;
    case "Notices":
    case "Notifications": {
      const ringing = bell(kit, object, kit.accent);
      ringing.position.y = .94;
      ringing.scale.setScalar(1.12);
      ringing.rotation.z = -.12;
      if (kind === "Notifications") kit.mesh(object, new THREE.SphereGeometry(.22, 32, 24), kit.white, .72, 1.72, .35);
      break;
    }
    case "Classes":
      person(kit, object, kit.accent, 1.18).position.set(0, 0, -.62);
      ([[-.92, .30], [0, .72], [.92, .30]] as const).forEach(([x, z]) => person(kit, object, kit.mist, .82).position.set(x, 0, z));
      break;
    case "Attendance":
      // The glass figure is the one who isn't here.
      person(kit, object, kit.accent).position.set(-1.0, 0, .1);
      person(kit, object, kit.glass).position.set(0, 0, .45);
      person(kit, object, kit.mist).position.set(1.0, 0, .1);
      break;
    default:
      if (values.length > 1) scores(kit, object, values);
      else {
        const base = book(kit, object, kit.haze, 2.2, true);
        base.position.y = .17;
        base.rotation.y = -.1;
        const board = clipboard(kit, object);
        board.position.set(-.22, 1.52, -.2);
        board.rotation.set(-.14, .06, .03);
        clock(kit, object, .86).position.set(.92, .88, .45);
      }
  }
  return object;
}

export function createWorld(kit: Kit, kind: SceneKind, values: number[]): World {
  if (kind === "welcome") return welcome(kit);
  if (kind === "journey") return journey(kit);
  return onStand(kit, pageObject(kit, kind, values));
}
