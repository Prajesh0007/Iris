import { lazy, Suspense, useEffect, useRef } from "react";
import { ArrowDown, BookOpen, Clock3, MessageSquareText } from "lucide-react";
import Lenis from "lenis";
import "lenis/dist/lenis.css";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import BlurText from "./vendor/react-bits/BlurText";
const IrisScene = lazy(() => import("./IrisScene"));

export function LandingHero({ brand }: { brand: React.ReactNode }) {
  return (
    <section className="cover">
      {brand}
      <Suspense fallback={null}>
        <IrisScene />
      </Suspense>
      <div className="hero-copy">
        <div className="kicker">
          <span /> Assessment workspace
        </div>
        <h1>
          <BlurText text="Show what you know." delay={70} animateBy="words" />
        </h1>
        <p>
          Take exams, practice interviews and review feedback in one workspace.
        </p>
        <a href="#workspace-guide" className="guide-link">
          Explore Iris <ArrowDown />
        </a>
      </div>
    </section>
  );
}

export function WorkspaceGuide() {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    gsap.registerPlugin(ScrollTrigger);
    const lenis = new Lenis({ anchors: true });
    const update = (time: number) => lenis.raf(time * 1000);
    lenis.on("scroll", ScrollTrigger.update);
    gsap.ticker.add(update);
    const context = gsap.context(() => {
      root.current?.querySelectorAll(".guide-card").forEach((item) => {
        gsap.from(item, {
          y: 28,
          opacity: 0,
          duration: 0.7,
          ease: "power2.out",
          clearProps: "transform,opacity",
          scrollTrigger: { trigger: item, start: "top 90%", once: true },
        });
      });
    }, root);
    return () => {
      context.revert();
      gsap.ticker.remove(update);
      lenis.destroy();
    };
  }, []);
  return (
    <section className="workspace-guide" id="workspace-guide" ref={root}>
      <h2>From practice to results</h2>
      <div className="guide-grid">
        {[
          [
            Clock3,
            "Timed exams",
            "Resume from saved answers and get scores for multiple choice questions.",
          ],
          [
            MessageSquareText,
            "Interviews",
            "Work through teacher-created prompts and receive individual feedback.",
          ],
          [
            BookOpen,
            "Classroom",
            "Find assignments, resources, attendance and class notices.",
          ],
        ].map(([Icon, title, description]) => {
          const CardIcon = Icon as typeof Clock3;
          return (
            <article className="guide-card" key={String(title)}>
              <CardIcon />
              <h3>{String(title)}</h3>
              <p>{String(description)}</p>
            </article>
          );
        })}
      </div>
    </section>
  );
}
