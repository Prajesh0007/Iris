import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

export default function WorkspaceMotion({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const surface = root.current;
    if (
      !enabled ||
      !surface ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    gsap.registerPlugin(ScrollTrigger);
    const animated = new WeakSet<Element>();
    const animations: gsap.core.Tween[] = [];
    function register() {
      for (const node of surface.querySelectorAll(
        "[data-scroll-card], .cards > article, .record, .campus-surface .panel",
      )) {
        if (animated.has(node)) continue;
        animated.add(node);
        if (node.getBoundingClientRect().top < innerHeight) continue;
        animations.push(
          gsap.from(node, {
            y: 16,
            opacity: 0,
            rotateX: 4,
            duration: 0.45,
            ease: "power2.out",
            clearProps: "transform,opacity",
            scrollTrigger: { trigger: node, start: "top 94%", once: true },
          }),
        );
      }
    }
    register();
    const observer = new MutationObserver(register);
    observer.observe(surface, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      animations.forEach((tween) => tween.revert());
    };
  }, [enabled]);
  return (
    <div className="view-surface" ref={root}>
      {children}
    </div>
  );
}
