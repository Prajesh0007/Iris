import { useEffect, useState } from "react";
import { api } from "./api";

let known: Promise<boolean> | undefined;
/** Whether the database has the tables behind the newest features. */
export function useFeatures() {
  const [ready, set] = useState(false);
  useEffect(() => {
    let active = true;
    known ??= api<{ campus: boolean }>("features").then((result) => result.campus, () => false);
    known.then((value) => {
      if (!value) known = undefined;
      if (active) set(value);
    });
    return () => { active = false; };
  }, []);
  return ready;
}
