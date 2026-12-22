import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Page } from "./pages";

type SceneKind = "journey" | "welcome" | Page;
const BLADES = 9;

/**
 * One blade of the iris: a crescent whose arc sits inside the rim. Turning it
 * about a pin on the rim swings the far end across the middle, as in a lens.
 */
function bladeGeometry() {
  const shape = new THREE.Shape();
  const sweep = 2.25;
  shape.absarc(0, 0, 2.02, 0, sweep, false);
  shape.absarc(0, 0, 1.16, sweep, 0, true);
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, { depth: .022, bevelEnabled: true, bevelThickness: .008, bevelSize: .012, bevelSegments: 2, curveSegments: 40 });
}

function createWorld(kind: SceneKind, values: number[]) {
  const world = new THREE.Group();
  const object = new THREE.Group();
  const chapters: THREE.Group[] = [];
  const blades: THREE.Group[] = [];
  const surface = (color: number, roughness = .38, metalness = .08) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  // White, greys and graphite. The accent marks the one part that matters.
  const graphite = surface(0x33353d, .40, .45);
  const slate = surface(0x858894, .38, .15);
  const accent = surface(0x4655c8, .30, .16);
  const white = surface(0xf6f6f8, .42);
  const mist = surface(0xc9cbd3, .38, .06);
  const tint = surface(0x98a2ee, .34, .14);
  const ink = surface(0x4b4d56, .5);
  const steel = surface(0xb4b7c4, .22, .8);
  const bladeMetal = surface(0x4a59cf, .26, .72);
  const materials = [graphite, slate, accent, white, mist, tint, ink, steel, bladeMetal];

  function mesh(parent: THREE.Group, geometry: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
    const item = new THREE.Mesh(geometry, mat);
    item.position.set(x, y, z);
    item.castShadow = true;
    item.receiveShadow = true;
    parent.add(item);
    return item;
  }

  function block(parent: THREE.Group, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, radius = .065) {
    return mesh(parent, new RoundedBoxGeometry(w, h, d, 3, Math.min(radius, w / 2, h / 2, d / 2)), mat, x, y, z);
  }
  function disc(parent: THREE.Group, radius: number, height: number, x: number, y: number, z: number, mat: THREE.Material) {
    return mesh(parent, new THREE.CylinderGeometry(radius, radius, height, 64), mat, x, y, z);
  }
  function ring(parent: THREE.Group, radius: number, width: number, mat: THREE.Material, y: number) {
    const hoop = mesh(parent, new THREE.TorusGeometry(radius, width, 10, 96), mat, 0, y, 0);
    hoop.rotation.x = Math.PI / 2;
    return hoop;
  }

  // The same plinth carries every object, so each page feels like one room.
  if (kind !== "welcome") {
    disc(world, 2.12, .14, 0, -1.29, 0, graphite);
    disc(world, 1.92, .16, 0, -1.14, 0, slate);
    disc(world, 1.86, .12, 0, -1.00, 0, graphite);
    ring(world, 2.13, .025, steel, -1.22);
  }
  world.add(object);

  function book(parent: THREE.Group, x: number, y: number, z: number, color: THREE.Material, angle = 0, width = 2.35) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.rotation.y = angle;
    block(group, width, .24, 1.38, 0, 0, 0, white, .045);
    block(group, width + .11, .055, 1.50, 0, .145, 0, color, .023);
    block(group, width + .11, .055, 1.50, 0, -.145, 0, color, .023);
    block(group, .16, .29, 1.50, -width / 2, 0, 0, color);
    for (let n = 0; n < 3; n++) block(group, width - .28, .012, .015, .07, -.07 + n * .06, .70, ink, .005);
    parent.add(group);
    return group;
  }
  function paper(parent: THREE.Group, color: THREE.Material = white) {
    const group = new THREE.Group();
    block(group, 1.88, 2.37, .15, 0, 0, 0, color, .11);
    block(group, 1.43, .24, .05, 0, .83, .10, slate);
    for (let n = 0; n < 3; n++) {
      const marker = mesh(group, new THREE.TorusGeometry(.105, .025, 8, 28), n === 1 ? slate : ink, -.62, .40 - n * .43, .11);
      if (n === 1) mesh(group, new THREE.CircleGeometry(.057, 24), mist, -.62, marker.position.y, .13);
      block(group, 1.06 - n * .10, .065, .035, .08, marker.position.y, .11, ink, .018);
    }
    block(group, .82, .09, .04, -.24, -.91, .11, tint, .02);
    parent.add(group);
    return group;
  }
  function clock(parent: THREE.Group) {
    const group = new THREE.Group();
    const rim = disc(group, .65, .19, 0, 0, 0, accent);
    rim.rotation.x = Math.PI / 2;
    mesh(group, new THREE.CircleGeometry(.56, 48), white, 0, 0, .11);
    for (let n = 0; n < 12; n++) {
      const a = n * Math.PI / 6;
      const mark = block(group, .039, .077, .024, Math.sin(a) * .45, Math.cos(a) * .45, .13, ink, .009);
      mark.rotation.z = -a;
    }
    block(group, .055, .36, .04, 0, .13, .15, slate, .015);
    const hand = block(group, .05, .29, .04, .12, -.04, .16, tint, .015);
    hand.rotation.z = 1.14;
    parent.add(group);
    return group;
  }
  function check(parent: THREE.Group, x: number, y: number, z: number) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const token = disc(group, .44, .17, 0, 0, 0, mist);
    token.rotation.x = Math.PI / 2;
    const first = block(group, .085, .24, .055, -.10, -.04, .12, graphite, .022);
    first.rotation.z = .7;
    const second = block(group, .085, .38, .055, .075, .035, .12, graphite, .022);
    second.rotation.z = -.72;
    parent.add(group);
    return group;
  }
  function person(parent: THREE.Group, x: number, y: number, z: number, mat: THREE.Material) {
    const figure = new THREE.Group();
    figure.position.set(x, y, z);
    mesh(figure, new THREE.SphereGeometry(.30, 32, 24), mat, 0, .66, 0);
    block(figure, .79, .67, .52, 0, .04, 0, mat, .24);
    parent.add(figure);
  }
  function conversation(parent: THREE.Group, x: number, y: number, z: number, mat: THREE.Material, back: boolean) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.rotation.z = back ? .12 : -.12;
    block(group, 1.88, 1.14, .25, 0, 0, 0, mat, .2);
    const tail = block(group, .33, .36, .21, -.58, -.58, 0, mat, .11);
    tail.rotation.z = .54;
    for (let n = 0; n < 3; n++) mesh(group, new THREE.SphereGeometry(.083, 20, 14), back ? white : graphite, -.36 + n * .36, 0, .16);
    parent.add(group);
  }

  function desk(parent: THREE.Group) {
    book(parent, 0, -.73, 0, slate, -.11);
    book(parent, -.05, -.38, 0, accent, .14);
    const page = paper(parent);
    page.position.set(-.29, .54, -.11);
    page.rotation.set(.05, -.10, -.18);
    const timer = clock(parent);
    timer.position.set(1.12, .15, .55);
    timer.rotation.y = -.24;
    check(parent, -1.30, .14, .58);
  }

  switch (kind) {
    case "welcome": {
      // Looking through the iris at a desk ready for work.
      const rim = mesh(object, new THREE.TorusGeometry(2.16, .20, 24, 128), graphite);
      rim.scale.z = 1.5;
      mesh(object, new THREE.TorusGeometry(2.40, .045, 12, 128), steel, 0, 0, .1);
      for (let n = 0; n < 60; n++) {
        const a = n * Math.PI / 30;
        const tick = block(object, n % 5 ? .02 : .035, n % 5 ? .08 : .15, .03, Math.sin(a) * 2.17, Math.cos(a) * 2.17, .30, n % 5 ? steel : tint, .008);
        tick.rotation.z = -a;
      }
      const geometry = bladeGeometry();
      for (let n = 0; n < BLADES; n++) {
        const seat = new THREE.Group();
        seat.rotation.z = n * Math.PI * 2 / BLADES;
        const pin = new THREE.Group();
        pin.position.x = 1.72;
        // A slight lean lets every blade pass over one neighbour and under the other.
        pin.rotation.x = .045;
        const blade = new THREE.Mesh(geometry, n % 3 === 0 ? accent : bladeMetal);
        blade.position.x = -1.72;
        blade.castShadow = blade.receiveShadow = true;
        pin.add(blade);
        seat.add(pin);
        object.add(seat);
        blades.push(pin);
      }
      const view = new THREE.Group();
      view.name = "Desk";
      view.position.set(0, -.12, -1.15);
      view.scale.setScalar(.74);
      desk(view);
      // Shallow enough to stay behind the blades when they shut.
      disc(view, 1.95, .14, 0, -.98, 0, graphite).scale.z = .55;
      world.add(view);
      break;
    }
    case "Notebook": {
      const left = new THREE.Group(), right = new THREE.Group();
      for (const [side, half] of [[-1, left], [1, right]] as const) {
        half.position.set(0, -.28, 0);
        half.rotation.z = side * .16;
        block(half, 1.42, .09, 1.95, side * .74, -.05, 0, accent, .04);
        block(half, 1.32, .13, 1.82, side * .70, .05, 0, white, .04);
        for (let n = 0; n < 5; n++) block(half, .92, .012, .03, side * .70, .12, -.62 + n * .27, n === 0 ? slate : ink, .006);
        object.add(half);
      }
      const pencil = new THREE.Group();
      const barrel = mesh(pencil, new THREE.CylinderGeometry(.085, .085, 1.5, 6), tint);
      barrel.position.y = .3;
      const tip = mesh(pencil, new THREE.ConeGeometry(.085, .24, 6), white, 0, -.57, 0);
      tip.rotation.x = Math.PI;
      mesh(pencil, new THREE.CylinderGeometry(.088, .088, .16, 16), mist, 0, 1.12, 0);
      pencil.position.set(.62, .62, .32);
      pencil.rotation.set(.2, 0, -.5);
      object.add(pencil);
      object.rotation.x = .28;
      break;
    }
    case "Account": {
      const shield = new THREE.Shape();
      shield.moveTo(0, 1.12);
      shield.bezierCurveTo(.42, .86, .72, .80, 1.0, .80);
      shield.bezierCurveTo(1.04, -.18, .66, -.82, 0, -1.16);
      shield.bezierCurveTo(-.66, -.82, -1.04, -.18, -1.0, .80);
      shield.bezierCurveTo(-.72, .80, -.42, .86, 0, 1.12);
      const plate = mesh(object, new THREE.ExtrudeGeometry(shield, { depth: .22, bevelEnabled: true, bevelSize: .07, bevelThickness: .07, bevelSegments: 4, curveSegments: 24 }), slate, 0, .28, -.2);
      plate.rotation.y = -.05;
      check(object, 0, .34, .24);
      break;
    }
    case "journey": {
      const assessment = new THREE.Group();
      assessment.name = "Assessment pivot";
      const page = paper(assessment);
      page.position.set(-.24, .28, 0);
      page.rotation.z = -.12;
      const timer = clock(assessment);
      timer.position.set(1.1, -.18, .4);
      const dialogue = new THREE.Group();
      dialogue.name = "Interview pivot";
      conversation(dialogue, -.5, .42, -.3, accent, true);
      conversation(dialogue, .48, -.08, .48, mist, false);
      const library = new THREE.Group();
      library.name = "Library pivot";
      book(library, 0, -.75, 0, slate, .15);
      book(library, 0, -.40, 0, accent, -.19);
      book(library, 0, -.05, 0, tint, .12);
      const upright = book(library, 0, .65, -.05, mist, -.15, 1.82);
      upright.rotation.z = .36;
      chapters.push(assessment, dialogue, library);
      for (const part of chapters) object.add(part);
      break;
    }
    case "Interviews":
      conversation(object, -.48, .4, -.29, accent, true);
      conversation(object, .48, -.06, .48, mist, false);
      break;
    case "Results":
      for (const [i, height] of [1.0, 1.55, 2.10].entries()) {
        block(object, .57, height, .69, -.84 + i * .84, -.92 + height / 2, 0, [slate, accent, mist][i], .105);
      }
      check(object, .95, .91, .57);
      break;
    case "Assignments":
    case "Exams": {
      const page = paper(object);
      page.position.set(-.24, .27, 0);
      page.rotation.z = -.12;
      if (kind === "Exams") {
        const timer = clock(object);
        timer.position.set(1.09, -.22, .42);
        timer.rotation.y = -.21;
      } else check(object, 1.05, -.16, .45);
      break;
    }
    case "Library":
      book(object, 0, -.75, 0, slate, .15);
      book(object, 0, -.40, 0, accent, -.19);
      book(object, 0, -.05, 0, tint, .12);
      const standing = book(object, 0, .65, -.05, mist, -.15, 1.82);
      standing.rotation.z = .36;
      break;
    case "Calendar": {
      const calendar = new THREE.Group();
      block(calendar, 2.25, 1.98, .23, 0, .10, 0, white, .12);
      block(calendar, 2.25, .48, .28, 0, .92, 0, slate, .09);
      for (const x of [-.58, .58]) {
        const loop = mesh(calendar, new THREE.TorusGeometry(.21, .055, 10, 28), accent, x, 1.13, .04);
        loop.rotation.y = Math.PI / 2;
      }
      for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
        block(calendar, .33, .27, .045, -.69 + .46 * col, .36 - row * .39, .15, row === 1 && col === 2 ? mist : accent, .04);
      }
      object.add(calendar);
      break;
    }
    case "Notifications":
    case "Notices": {
      const bell = mesh(object, new THREE.ConeGeometry(.88, 1.38, 48, 1, false), tint, 0, .17, 0);
      bell.rotation.z = -.15;
      disc(object, .91, .14, 0, -.54, 0, tint);
      mesh(object, new THREE.SphereGeometry(.23, 24, 20), accent, 0, -.78, 0);
      mesh(object, new THREE.SphereGeometry(.18, 24, 20), tint, 0, .92, 0);
      check(object, .91, .36, .45);
      break;
    }
    case "Classes":
    case "Attendance":
      person(object, -.82, -.38, -.13, slate);
      person(object, .82, -.38, -.13, accent);
      person(object, 0, -.27, .48, white);
      if (kind === "Attendance") check(object, .90, .71, .53);
      break;
    default: {
      if (values.length < 2) {
        desk(object);
        break;
      }
      // Real scores, oldest to newest. Full height is 100%, marked by the thin frame.
      const full = 2.35, step = .66, start = -(values.length - 1) * step / 2;
      values.forEach((value, i) => {
        const height = Math.max(.06, full * value / 100);
        const latest = i === values.length - 1;
        block(object, .44, height, .44, start + i * step, -.94 + height / 2, 0, latest ? accent : mist, .05);
        const cap = block(object, .44, .02, .44, start + i * step, -.94 + full, 0, white, .01);
        cap.castShadow = false;
      });
      break;
    }
  }
  return { world, object, materials, chapters, blades };
}

export default function IrisScene({ section = "welcome", values = [] }: { section?: SceneKind; values?: number[] }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = matchMedia("(hover: hover) and (pointer: fine)");
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    container.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, .1, 50);
    const { world, object, materials, chapters, blades } = createWorld(section, values);
    const welcome = section === "welcome";
    // Soft studio reflections, so metal and paper look like different materials.
    const studio = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const environment = studio.fromScene(room, .04);
    room.dispose();
    studio.dispose();
    scene.environment = environment.texture;
    scene.environmentIntensity = .62;
    scene.add(world, new THREE.HemisphereLight(0xffffff, 0x3a3b42, .8));

    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(-4, 7, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 4;
    key.shadow.camera.bottom = -4;
    key.shadow.bias = -.001;
    const rim = new THREE.DirectionalLight(0xdfe2ff, 1.7);
    rim.position.set(4, 2, -4);
    scene.add(key, rim);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: .24 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -1.43;
    ground.receiveShadow = true;
    if (!welcome) scene.add(ground);

    const rest = welcome ? -.16 : -.28;
    world.rotation.y = rest;
    let targetX = 0;
    let targetY = rest;
    // Blade angle: 0 is wide open, 1 is shut. A pointer near the middle widens it.
    const relaxed = .12;
    let aperture = welcome && !motion.matches ? 1 : relaxed;
    let targetAperture = relaxed;
    // The blades meet in the middle at 0.7 radians, and their tips stay inside the rim.
    const setBlades = () => blades.forEach((pin) => { pin.rotation.z = aperture * .78; });
    setBlades();
    let frame = 0;
    let visible = false;
    let previous = 0;
    let intro = motion.matches ? 1 : 0;
    const story = container.closest(".scroll-story");
    let scrollProgress = 0;
    function scrollPose() {
      if (!story || section !== "journey") return;
      const bounds = story.getBoundingClientRect();
      const max = Math.max(1, bounds.height - window.innerHeight);
      scrollProgress = THREE.MathUtils.clamp(-bounds.top / max, 0, 1);
      if (motion.matches) scrollProgress = 0;
      const stage = scrollProgress * 2;
      chapters.forEach((part, i) => {
        const gap = i - stage;
        const prominence = Math.max(0, 1 - Math.abs(gap));
        const eased = prominence * prominence * (3 - 2 * prominence);
        part.visible = Math.abs(gap) < 1.05;
        part.position.set(gap * 2.55, -.10 + eased * .27, -.85 * Math.abs(gap));
        part.rotation.set(.06 * gap, .70 * gap, -.12 * gap);
        part.scale.setScalar(.58 + .42 * eased);
      });
      world.rotation.y = -.36 + scrollProgress * .95;
      world.rotation.x = -.025 + Math.sin(scrollProgress * Math.PI) * .11;
    }
    scrollPose();

    const draw = () => renderer.render(scene, camera);
    const resize = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = container;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      if (welcome) {
        camera.position.set(0, .1, Math.max(8.7, 8.7 / camera.aspect));
        camera.lookAt(0, 0, 0);
      } else {
        camera.position.set(2.6, 2.7, Math.max(8.6, 7.2 / camera.aspect));
        camera.lookAt(0, -.05, 0);
      }
      camera.updateProjectionMatrix();
      draw();
    });
    resize.observe(container);

    const animate = (now: number) => {
      frame = 0;
      const dt = Math.min((now - (previous || now)) / 1000, .05);
      previous = now;
      const duration = welcome ? .75 : .45;
      intro = Math.min(1, intro + dt / duration);
      const eased = 1 - Math.pow(1 - intro, 3);
      if (section === "journey") {
        scrollPose();
        draw();
        previous = 0;
        return;
      }
      world.rotation.y = THREE.MathUtils.damp(world.rotation.y, targetY, 12, dt);
      world.rotation.x = THREE.MathUtils.damp(world.rotation.x, targetX, 12, dt);
      if (welcome) {
        aperture = THREE.MathUtils.damp(aperture, targetAperture, 2.6, dt);
        setBlades();
      } else {
        object.position.y = (1 - eased) * .46;
        object.rotation.y = (1 - eased) * -.9;
      }
      draw();
      if (visible && (intro < 1 || (welcome && Math.abs(aperture - targetAperture) > .002) || Math.abs(world.rotation.y - targetY) > .003 || Math.abs(world.rotation.x - targetX) > .003)) frame = requestAnimationFrame(animate);
      else previous = 0;
    };
    function schedule() {
      if (visible && !motion.matches && !frame) frame = requestAnimationFrame(animate);
    }
    const move = (event: PointerEvent) => {
      if (section === "journey" || !pointer.matches || motion.matches) return;
      const bounds = container.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width - .5;
      const y = (event.clientY - bounds.top) / bounds.height - .5;
      targetY = rest + x * (welcome ? .5 : .85);
      targetX = y * (welcome ? .3 : .38);
      targetAperture = Math.min(.5, Math.hypot(x, y) * .75);
      schedule();
    };
    const leave = () => {
      targetX = 0;
      targetY = rest;
      targetAperture = relaxed;
      schedule();
    };
    const onScroll = () => {
      if (visible && section === "journey") schedule();
    };
    if (section === "journey") window.addEventListener("scroll", onScroll, { passive: true });
    container.addEventListener("pointermove", move);
    container.addEventListener("pointerleave", leave);
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) schedule();
      else {
        cancelAnimationFrame(frame);
        frame = 0;
        previous = 0;
      }
    });
    observer.observe(container);
    const motionChanged = () => {
      if (motion.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        intro = 1;
        object.position.y = 0;
        object.rotation.y = 0;
        world.rotation.set(0, rest, 0);
        aperture = relaxed;
        setBlades();
        draw();
      }
    };
    motion.addEventListener("change", motionChanged);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", onScroll);
      container.removeEventListener("pointermove", move);
      container.removeEventListener("pointerleave", leave);
      motion.removeEventListener("change", motionChanged);
      scene.traverse((node) => {
        if (node instanceof THREE.Mesh) node.geometry.dispose();
      });
      ground.geometry.dispose();
      ground.material.dispose();
      environment.dispose();
      materials.forEach((mat) => mat.dispose());
      key.shadow.map?.dispose();
      renderer.dispose();
      // Browsers allow only a few live WebGL contexts, and every page has a scene.
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
    // Scores are fixed for the life of a scene. The dashboard remounts it when they change.
  }, [section]);
  return <div className="iris-scene" ref={host} aria-hidden="true" />;
}
