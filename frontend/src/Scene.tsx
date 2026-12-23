import { lazy, Suspense } from "react";
import type { SceneKind } from "./IrisScene";

// The dial on the lens is lettered in the site's own typeface, so it waits for it.
const IrisScene = lazy(async () => {
  const [scene] = await Promise.all([
    import("./IrisScene"),
    document.fonts?.load('600 20px "Atkinson Hyperlegible Next Variable"').catch(() => undefined),
  ]);
  return scene;
});

/** A 3D scene that loads after the page and leaves its space empty until then. */
export default function Scene({ section, values }: { section: SceneKind; values?: number[] }) {
  return <Suspense fallback={null}><IrisScene section={section} values={values} /></Suspense>;
}
