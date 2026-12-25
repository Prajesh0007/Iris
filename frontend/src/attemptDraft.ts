export type Answer = string | number | number[];

export type AttemptWork = {
  answers: Record<string, Answer>;
  flags: string[];
};

type Draft = { base: AttemptWork; work: AttemptWork };

function storageKey(id: string) {
  return "iris-attempt-draft:" + id;
}

function sameAnswer(a: Answer | undefined, b: Answer | undefined) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function usableAnswer(value: unknown): value is Answer {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isInteger(value)) ||
    (Array.isArray(value) && value.length <= 8 && value.every(Number.isInteger))
  );
}

export function recoverAttemptDraft(
  id: string,
  server: AttemptWork,
  questionIds: string[],
) {
  const untouched = { work: server, conflict: false };
  try {
    const raw = sessionStorage.getItem(storageKey(id));
    if (!raw) return untouched;
    const local = JSON.parse(raw) as Draft;
    if (
      !local?.base?.answers ||
      !local.work?.answers ||
      !Array.isArray(local.base.flags) ||
      !Array.isArray(local.work.flags)
    )
      return untouched;

    const answers = { ...server.answers };
    const flags = new Set(server.flags);
    let changed = false;
    let conflict = false;
    for (const questionId of questionIds) {
      const previous = local.base.answers[questionId];
      const draft = local.work.answers[questionId];
      const remote = server.answers[questionId];
      if (
        usableAnswer(draft) &&
        !sameAnswer(previous, draft) &&
        !sameAnswer(draft, remote)
      ) {
        if (sameAnswer(previous, remote)) {
          answers[questionId] = draft;
          changed = true;
        } else {
          conflict = true;
        }
      }
      const wasFlagged = local.base.flags.includes(questionId);
      const flagged = local.work.flags.includes(questionId);
      if (flagged !== wasFlagged && flagged !== flags.has(questionId)) {
        if (flagged) flags.add(questionId);
        else flags.delete(questionId);
        changed = true;
      }
    }
    return {
      work: changed ? { answers, flags: [...flags] } : server,
      conflict,
    };
  } catch {
    return untouched;
  }
}

export function persistAttemptDraft(
  id: string,
  base: AttemptWork,
  work: AttemptWork,
) {
  try {
    if (base === work) sessionStorage.removeItem(storageKey(id));
    else sessionStorage.setItem(storageKey(id), JSON.stringify({ base, work }));
    return true;
  } catch {
    return false;
  }
}
