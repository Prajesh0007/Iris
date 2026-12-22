import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, BookOpen, Clock3, MessageSquareText } from "lucide-react";
const IrisScene = lazy(() => import("./IrisScene"));

export function LandingHero({ brand }: { brand: React.ReactNode }) {
  return (
    <section className="cover">
      {brand}
      <div className="hero-copy">
        <h1>Make learning visible.</h1>
        <p>One place for your assessments, classroom work and feedback.</p>
        <a href="#workspace-guide" className="guide-link">Explore the experience <ArrowDown /></a>
      </div>
      <Suspense fallback={null}><IrisScene /></Suspense>
    </section>
  );
}

const guide = [
  { Icon: Clock3, title: "Make every answer count.", label: "Assessments", description: "Take timed exams, mark questions for review, and resume from saved answers. Teachers can build assessments and review individual responses." },
  { Icon: MessageSquareText, title: "Practice the conversation.", label: "Interviews", description: "Work through prompts at your own pace, respond thoughtfully, and get feedback from your teacher." },
  { Icon: BookOpen, title: "Bring the classroom together.", label: "Classroom", description: "Find assignments, resources, attendance and notices alongside your assessment results." },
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
        <h2>From preparation to progress.</h2>
        <p>Three workflows. One academic workspace.</p>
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
        <h2>Ready when you are.</h2>
        <a href="#sign-in" className="primary-access">Open your workspace <ArrowUpRight /></a>
      </div>
    </section>
  );
}
