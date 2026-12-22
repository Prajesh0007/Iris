import { useEffect, useRef } from "react";
import * as THREE from "three";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

export default function IrisScene({
  scrollDepth = false,
}: {
  scrollDepth?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(37, 1, 0.1, 30);
    camera.position.z = 8.8;
    const rings = new THREE.Group();
    scene.add(rings, new THREE.HemisphereLight(0xc7e3ff, 0x201a54, 2.5));
    const key = new THREE.DirectionalLight(0xb5a2ff, 4);
    key.position.set(2, 4, 3);
    const rim = new THREE.PointLight(0x7756ff, 45, 12);
    rim.position.set(-3, -2, 2);
    scene.add(key, rim);
    for (let i = 0; i < 12; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1.03 + i * 0.075, 0.023 + i * 0.0014, 10, 96),
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color().setHSL(0.67 + i * 0.009, 0.88, 0.6),
          roughness: 0.25,
          metalness: 0.4,
          clearcoat: 1,
        }),
      );
      ring.rotation.set(0.35 + i * 0.084, 0.1 + i * 0.12, i * 0.28);
      ring.position.z = (i - 6) * 0.037;
      rings.add(ring);
    }
    rings.rotation.set(-0.22, 0.55, 0.22);
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.42, 3),
      new THREE.MeshPhysicalMaterial({
        color: 0x9872ff,
        roughness: 0.18,
        metalness: 0.38,
        clearcoat: 1,
      }),
    );
    scene.add(core);
    const draw = () => renderer.render(scene, camera);
    const resize = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = container;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      draw();
    });
    resize.observe(container);
    const animation =
      reduced || scrollDepth
        ? null
        : gsap.to(rings.rotation, {
            y: Math.PI * 2 + 0.55,
            duration: 26,
            ease: "none",
            repeat: -1,
            onUpdate: draw,
          });
    const visibility = new IntersectionObserver(([entry]) =>
      animation?.paused(!entry.isIntersecting),
    );
    visibility.observe(container);
    let depth: gsap.core.Tween | undefined;
    if (scrollDepth && !reduced) {
      gsap.registerPlugin(ScrollTrigger);
      depth = gsap.to(rings.rotation, {
        x: 0.65,
        scrollTrigger: {
          trigger: container,
          start: "top top",
          end: "bottom top",
          scrub: true,
        },
        onUpdate: draw,
      });
    }
    return () => {
      visibility.disconnect();
      resize.disconnect();
      animation?.kill();
      depth?.revert();
      scene.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          node.geometry.dispose();
          node.material.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [scrollDepth]);
  return <div className="iris-scene" ref={host} aria-hidden="true" />;
}
