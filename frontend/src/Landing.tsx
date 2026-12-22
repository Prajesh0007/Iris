import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, BookOpen, Clock3, MessageSquareText } from "lucide-react";
import BlurText from "./vendor/react-bits/BlurText";
const IrisScene = lazy(() => import("./IrisScene"));

export function LandingHero({ brand }: { brand: React.ReactNode }) {
  return (
    <section className="cover">
      {brand}
      <div className="hero-copy">
        <div role="heading" aria-level={1} className="hero-title"><BlurText text="See how learning is going." effect="focus" animateBy="words" delay={90} trigger="load" /></div>
        <p>Exams, coursework, attendance and feedback for your school, in one place.</p>
        <a href="#workspace-guide" className="guide-link">See how it works <ArrowDown aria-hidden="true" /></a>
      </div>
      <div className="cover-scene"><Suspense fallback={null}><IrisScene /></Suspense></div>
    </section>
  );
}

const guide = [
  { Icon: Clock3, title: "Exams that don’t lose your work", label: "Assessments", description: "Every answer saves as you type, so a closed laptop costs you nothing but time. Teachers see who has started, and which questions went badly." },
  { Icon: MessageSquareText, title: "Interview practice with real feedback", label: "Interviews", description: "Teachers set the prompts. Students answer in writing and get marks and comments on each response." },
  { Icon: BookOpen, title: "The rest of the school day", label: "Classroom", description: "Assignments, shared files, attendance, notices and a private notebook that turns into revision cards." },
];

export function WorkspaceGuide() {
  const story = useRef<HTMLDivElement>(null);
  const [sceneReady, setSceneReady] = useState(false);
  useEffect(() => {
    const element = story.current;
    if (!element) return;
    if (!("IntersectionObserver" in window)) {
      setSceneReady(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setSceneReady(true);
        observer.disconnect();
      }
    }, { rootMargin: "350px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <section className="workspace-guide" id="workspace-guide">
      <div className="guide-heading">
        <h2>What you’ll use Iris for</h2>
      </div>
      <div className="scroll-story" ref={story}>
        <div className="story-stage">
          {sceneReady && <Suspense fallback={null}><IrisScene section="journey" /></Suspense>}
        </div>
        <div className="story-copy">
          {guide.map(({ Icon, title, label, description }) => (
            <article className="story-chapter" key={label}>
              <div className="story-label"><Icon aria-hidden="true" />{label}</div>
              <h3>{title}</h3>
              <p>{description}</p>
            </article>
          ))}
        </div>
      </div>
      <div className="guide-end">
        <h2>Your school already has a place here.</h2>
        <a href="#sign-in" className="primary-access">Sign in <ArrowUpRight aria-hidden="true" /></a>
      </div>
    </section>
  );
}
