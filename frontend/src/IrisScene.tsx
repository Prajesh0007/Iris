import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

type SceneKind = "journey" | "welcome" | "Overview" | "Exams" | "Interviews" | "Results" | "Assignments" | "Library" | "Calendar" | "Notices" | "Classes" | "Attendance";

function createWorld(kind: SceneKind) {
  const world = new THREE.Group();
  const object = new THREE.Group();
  const chapters: THREE.Group[] = [];
  const surface = (color: number, roughness = .38, metalness = .08) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const midnight = surface(0x242823, .48, .28);
  const blue = surface(0x667568, .28, .18);
  const violet = surface(0xb8bfb4, .30, .13);
  const ivory = surface(0xf2f0e8, .30);
  const mint = surface(0x96b69b, .33, .10);
  const gold = surface(0xa0a99c, .33, .18);
  const ink = surface(0x4c554d, .46);
  const ringMaterial = new THREE.MeshStandardMaterial({ color: 0x8eaa91, emissive: 0x263c2b, emissiveIntensity: .30, metalness: .5, roughness: .32 });
  const materials = [midnight, blue, violet, ivory, mint, gold, ink, ringMaterial];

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

  // An illuminated plinth turns every academic module into an object in the same room.
  disc(world, 2.12, .14, 0, -1.29, 0, midnight);
  disc(world, 1.92, .16, 0, -1.14, 0, blue);
  disc(world, 1.86, .12, 0, -1.00, 0, midnight);
  ring(world, 2.13, .025, ringMaterial, -1.22);
  ring(world, 2.45, .017, ringMaterial, -1.10);
  world.add(object);

  function book(parent: THREE.Group, x: number, y: number, z: number, color: THREE.Material, angle = 0, width = 2.35) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.rotation.y = angle;
    block(group, width, .24, 1.38, 0, 0, 0, ivory, .045);
    block(group, width + .11, .055, 1.50, 0, .145, 0, color, .023);
    block(group, width + .11, .055, 1.50, 0, -.145, 0, color, .023);
    block(group, .16, .29, 1.50, -width / 2, 0, 0, color);
    for (let n = 0; n < 3; n++) block(group, width - .28, .012, .015, .07, -.07 + n * .06, .70, ink, .005);
    parent.add(group);
    return group;
  }
  function paper(parent: THREE.Group, color: THREE.Material = ivory) {
    const group = new THREE.Group();
    block(group, 1.88, 2.37, .15, 0, 0, 0, color, .11);
    block(group, 1.43, .24, .05, 0, .83, .10, blue);
    for (let n = 0; n < 3; n++) {
      const marker = mesh(group, new THREE.TorusGeometry(.105, .025, 8, 28), n === 1 ? blue : ink, -.62, .40 - n * .43, .11);
      if (n === 1) mesh(group, new THREE.CircleGeometry(.057, 24), mint, -.62, marker.position.y, .13);
      block(group, 1.06 - n * .10, .065, .035, .08, marker.position.y, .11, ink, .018);
    }
    block(group, .82, .09, .04, -.24, -.91, .11, gold, .02);
    parent.add(group);
    return group;
  }
  function clock(parent: THREE.Group) {
    const group = new THREE.Group();
    const rim = disc(group, .65, .19, 0, 0, 0, violet);
    rim.rotation.x = Math.PI / 2;
    mesh(group, new THREE.CircleGeometry(.56, 48), ivory, 0, 0, .11);
    for (let n = 0; n < 12; n++) {
      const a = n * Math.PI / 6;
      const mark = block(group, .039, .077, .024, Math.sin(a) * .45, Math.cos(a) * .45, .13, ink, .009);
      mark.rotation.z = -a;
    }
    block(group, .055, .36, .04, 0, .13, .15, blue, .015);
    const hand = block(group, .05, .29, .04, .12, -.04, .16, gold, .015);
    hand.rotation.z = 1.14;
    parent.add(group);
    return group;
  }
  function check(parent: THREE.Group, x: number, y: number, z: number) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const token = disc(group, .44, .17, 0, 0, 0, mint);
    token.rotation.x = Math.PI / 2;
    const first = block(group, .085, .24, .055, -.10, -.04, .12, midnight, .022);
    first.rotation.z = .7;
    const second = block(group, .085, .38, .055, .075, .035, .12, midnight, .022);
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
    for (let n = 0; n < 3; n++) mesh(group, new THREE.SphereGeometry(.083, 20, 14), back ? ivory : midnight, -.36 + n * .36, 0, .16);
    parent.add(group);
  }

  switch (kind) {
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
      conversation(dialogue, -.5, .42, -.3, violet, true);
      conversation(dialogue, .48, -.08, .48, mint, false);
      const library = new THREE.Group();
      library.name = "Library pivot";
      book(library, 0, -.75, 0, blue, .15);
      book(library, 0, -.40, 0, violet, -.19);
      book(library, 0, -.05, 0, gold, .12);
      const upright = book(library, 0, .65, -.05, mint, -.15, 1.82);
      upright.rotation.z = .36;
      chapters.push(assessment, dialogue, library);
      for (const part of chapters) object.add(part);
      break;
    }
    case "Interviews":
      conversation(object, -.48, .4, -.29, violet, true);
      conversation(object, .48, -.06, .48, mint, false);
      break;
    case "Results":
      for (const [i, height] of [1.0, 1.55, 2.10].entries()) {
        block(object, .57, height, .69, -.84 + i * .84, -.92 + height / 2, 0, [blue, violet, mint][i], .105);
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
      book(object, 0, -.75, 0, blue, .15);
      book(object, 0, -.40, 0, violet, -.19);
      book(object, 0, -.05, 0, gold, .12);
      const standing = book(object, 0, .65, -.05, mint, -.15, 1.82);
      standing.rotation.z = .36;
      break;
    case "Calendar": {
      const calendar = new THREE.Group();
      block(calendar, 2.25, 1.98, .23, 0, .10, 0, ivory, .12);
      block(calendar, 2.25, .48, .28, 0, .92, 0, blue, .09);
      for (const x of [-.58, .58]) {
        const loop = mesh(calendar, new THREE.TorusGeometry(.21, .055, 10, 28), violet, x, 1.13, .04);
        loop.rotation.y = Math.PI / 2;
      }
      for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
        block(calendar, .33, .27, .045, -.69 + .46 * col, .36 - row * .39, .15, row === 1 && col === 2 ? mint : violet, .04);
      }
      object.add(calendar);
      break;
    }
    case "Notices": {
      const bell = mesh(object, new THREE.ConeGeometry(.88, 1.38, 48, 1, false), gold, 0, .17, 0);
      bell.rotation.z = -.15;
      disc(object, .91, .14, 0, -.54, 0, gold);
      mesh(object, new THREE.SphereGeometry(.23, 24, 20), violet, 0, -.78, 0);
      mesh(object, new THREE.SphereGeometry(.18, 24, 20), gold, 0, .92, 0);
      check(object, .91, .36, .45);
      break;
    }
    case "Classes":
    case "Attendance":
      person(object, -.82, -.38, -.13, blue);
      person(object, .82, -.38, -.13, violet);
      person(object, 0, -.27, .48, ivory);
      if (kind === "Attendance") check(object, .90, .71, .53);
      break;
    default: {
      book(object, 0, -.73, 0, blue, -.11);
      book(object, -.05, -.38, 0, violet, .14);
      const page = paper(object);
      page.position.set(-.29, .54, -.11);
      page.rotation.set(.05, -.10, -.18);
      const timer = clock(object);
      timer.position.set(1.12, .15, .55);
      timer.rotation.y = -.24;
      check(object, -1.30, .14, .58);
      break;
    }
  }
  return { world, object, materials, chapters };
}

export default function IrisScene({ section = "welcome" }: { section?: SceneKind }) {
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
    renderer.toneMappingExposure = 1.45;
    container.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, .1, 50);
    const { world, object, materials, chapters } = createWorld(section);
    scene.add(world, new THREE.HemisphereLight(0xf3f2e8, 0x303b32, 2.2));

    const key = new THREE.DirectionalLight(0xfff1da, 3.3);
    key.position.set(-4, 7, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 4;
    key.shadow.camera.bottom = -4;
    key.shadow.bias = -.001;
    const rim = new THREE.DirectionalLight(0xd7e9db, 2.7);
    rim.position.set(4, 2, -4);
    scene.add(key, rim);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.ShadowMaterial({ opacity: .24 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -1.43;
    ground.receiveShadow = true;
    scene.add(ground);

    world.rotation.y = -.28;
    let targetX = 0;
    let targetY = -.28;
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
      const distance = Math.max(8.6, 7.2 / camera.aspect);
      camera.position.set(2.6, 2.7, distance);
      camera.lookAt(0, -.05, 0);
      camera.updateProjectionMatrix();
      draw();
    });
    resize.observe(container);

    const animate = (now: number) => {
      frame = 0;
      const dt = Math.min((now - (previous || now)) / 1000, .05);
      previous = now;
      const duration = section === "welcome" ? .75 : .26;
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
      object.position.y = (1 - eased) * .46;
      object.rotation.y = (1 - eased) * -.9;
      draw();
      if (visible && (intro < 1 || Math.abs(world.rotation.y - targetY) > .003 || Math.abs(world.rotation.x - targetX) > .003)) frame = requestAnimationFrame(animate);
      else previous = 0;
    };
    function schedule() {
      if (visible && !motion.matches && !frame) frame = requestAnimationFrame(animate);
    }
    const move = (event: PointerEvent) => {
      if (section === "journey" || !pointer.matches || motion.matches) return;
      const bounds = container.getBoundingClientRect();
      targetY = -.28 + ((event.clientX - bounds.left) / bounds.width - .5) * .85;
      targetX = ((event.clientY - bounds.top) / bounds.height - .5) * .38;
      schedule();
    };
    const leave = () => {
      targetX = 0;
      targetY = -.28;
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
        world.rotation.set(0, -.28, 0);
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
      ground.material.dispose();
      materials.forEach((mat) => mat.dispose());
      key.shadow.map?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [section]);
  return <div className="iris-scene" ref={host} aria-hidden="true" />;
}
