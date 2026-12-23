import { useEffect, useRef } from "react";
import * as THREE from "three";
import { createKit, studioLight } from "./scene/kit";
import { createWorld, type SceneKind } from "./scene/worlds";

export type { SceneKind };
const { clamp, damp, smoothstep } = THREE.MathUtils;

export default function IrisScene({ section, values = [] }: { section: SceneKind; values?: number[] }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = matchMedia("(hover: hover) and (pointer: fine)");
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      return;
    }
    const large = section === "welcome" || section === "journey";
    renderer.setPixelRatio(Math.min(devicePixelRatio, large ? 1.5 : 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // Keeps the accent on screen the same colour as the accent in the stylesheet.
    renderer.toneMapping = THREE.NeutralToneMapping;
    container.append(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(large ? 30 : 34, 1, .1, 60);
    const kit = createKit();
    const world = createWorld(kit, section, values);
    const tilt = new THREE.Group();
    tilt.add(world.root);
    scene.add(tilt);
    const studio = studioLight(renderer);
    scene.environment = studio.texture;
    scene.environmentIntensity = 1;

    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(-4, 6, 7);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(large ? 1536 : 1024);
    Object.assign(key.shadow.camera, { left: -3.4, right: 3.4, top: 3.4, bottom: -3.4, near: 2, far: 18 });
    key.shadow.bias = -.0006;
    key.shadow.normalBias = .02;
    key.shadow.radius = 5;
    const back = new THREE.DirectionalLight(0xdfe8ff, 1.3);
    back.position.set(5, 3, -5);
    scene.add(key, back);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShadowMaterial({ color: 0x2c4290, opacity: .2 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -1.645;
    ground.receiveShadow = true;
    if (!large) scene.add(ground);

    // Where things are, and where they are heading. Each frame closes part of the gap.
    const rest = section === "welcome" ? { x: .10, y: -.46 } : section === "journey" ? { x: .06, y: 0 } : { x: 0, y: -.22 };
    const aim = { x: 0, y: 0 };
    const now = { x: 0, y: 0, out: 0, stage: 0, turn: 0 };
    const goal = { ...now, out: 1 };
    const pace = { x: 9, y: 9, out: section === "welcome" ? 2.4 : 4, stage: 8, turn: 9 };
    let frame = 0, visible = false, previous = 0, height = 1;

    function readScroll() {
      const place = (container!.closest(section === "journey" ? ".scroll-story" : ".cover") ?? container!).getBoundingClientRect();
      height = innerHeight;
      let level = 0;
      if (section === "journey") {
        const length = Math.max(1, place.height - height);
        // Half a stage before the first chapter and after the last, so the shutter opens and closes the story.
        goal.stage = clamp(-place.top / length, 0, 1) * 2 - clamp(place.top / height, 0, 1) * .8 + clamp((-place.top - length) / height, 0, 1) * .8;
        if (still.matches) goal.stage = clamp(Math.round(goal.stage), 0, 2);
      } else if (section === "welcome") {
        // Scrolling away turns the lens to face you and shuts it.
        level = still.matches ? 0 : clamp(-place.top / (place.height * .8), 0, 1);
        goal.out = 1 - smoothstep(level, .1, .8);
        goal.turn = level;
      } else goal.turn = still.matches ? 0 : clamp(scrollY / 420, 0, 1) * .9;
      goal.x = rest.x * (1 - level) + aim.x;
      goal.y = rest.y * (1 - level) + aim.y;
    }
    const draw = () => {
      world.pose(now);
      tilt.rotation.set(now.x, now.y, 0);
      renderer.render(scene, camera);
    };
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = previous = 0;
      Object.assign(now, goal);
      draw();
    };
    const step = (time: number) => {
      const dt = Math.min((time - (previous || time - 16)) / 1000, .05);
      previous = time;
      let moving = false;
      for (const part of Object.keys(now) as (keyof typeof now)[]) {
        now[part] = damp(now[part], goal[part], pace[part], dt);
        if (Math.abs(now[part] - goal[part]) > .0015) moving = true;
        else now[part] = goal[part];
      }
      draw();
      frame = visible && moving ? requestAnimationFrame(step) : 0;
      if (!frame) previous = 0;
    };
    // Draws only while something is moving and on screen.
    const wake = () => {
      if (!visible) return;
      readScroll();
      if (still.matches) settle();
      else if (!frame) frame = requestAnimationFrame(step);
    };

    const resize = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = container;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      if (large) camera.position.set(0, 0, (section === "journey" ? 9.7 : 10.3) / Math.min(1, camera.aspect));
      else camera.position.set(0, 2.5, 7.3 / Math.min(1, camera.aspect));
      camera.lookAt(0, large ? 0 : -.3, 0);
      camera.updateProjectionMatrix();
      draw();
    });
    const watch = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) wake();
      else {
        cancelAnimationFrame(frame);
        frame = previous = 0;
      }
    });
    const move = (event: PointerEvent) => {
      if (!pointer.matches || still.matches) return;
      const bounds = container.getBoundingClientRect();
      aim.y = ((event.clientX - bounds.left) / bounds.width - .5) * (large ? .5 : .8);
      aim.x = ((event.clientY - bounds.top) / bounds.height - .5) * (large ? .3 : .36);
      wake();
    };
    const leave = () => {
      aim.x = aim.y = 0;
      wake();
    };
    // Prepared up front, so nothing stalls when an object first comes through the lens.
    renderer.compile(scene, camera);
    readScroll();
    if (still.matches || section === "journey") Object.assign(now, goal);
    else now.y = goal.y;
    resize.observe(container);
    watch.observe(container);
    // The landing scenes follow the pointer anywhere over their section, not just over the canvas.
    const reach = container.closest<HTMLElement>(".cover, .story-stage") ?? container;
    reach.addEventListener("pointermove", move);
    reach.addEventListener("pointerleave", leave);
    addEventListener("scroll", wake, { passive: true });
    still.addEventListener("change", wake);

    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      resize.disconnect();
      reach.removeEventListener("pointermove", move);
      reach.removeEventListener("pointerleave", leave);
      removeEventListener("scroll", wake);
      still.removeEventListener("change", wake);
      scene.traverse((node) => {
        if (node instanceof THREE.InstancedMesh) node.dispose();
        if (node instanceof THREE.Mesh) node.geometry.dispose();
      });
      ground.geometry.dispose();
      ground.material.dispose();
      kit.dispose();
      studio.dispose();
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
