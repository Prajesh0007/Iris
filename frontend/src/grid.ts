/** Where a widget sits on a board twelve columns wide. */
export type Cell = { id: string; x: number; y: number; w: number; h: number };
export const COLUMNS = 12, ROW = 100, GAP = 16, TALLEST = 6;

const overlap = (a: Cell, b: Cell) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const inOrder = (cells: Cell[]) => [...cells].sort((a, b) => a.y - b.y || a.x - b.x);

/** Lets every widget float up until it touches another. The held one stays put and the rest make room for it. */
export function settle(cells: Cell[], held?: string): Cell[] {
  const kept = cells.filter((cell) => cell.id === held);
  const placed = [...kept];
  for (const cell of inOrder(cells)) {
    if (cell.id === held) continue;
    const next = { ...cell, y: 0 };
    while (placed.some((other) => overlap(next, other))) next.y++;
    placed.push(next);
  }
  return cells.map((cell) => placed.find((other) => other.id === cell.id)!);
}

/** The first free place that is big enough, looking row by row. */
export function place(cells: Cell[], id: string, w: number, h: number): Cell[] {
  for (let y = 0; ; y++)
    for (let x = 0; x + w <= COLUMNS; x++) {
      const next = { id, x, y, w, h };
      if (!cells.some((cell) => overlap(next, cell))) return settle([...cells, next]);
    }
}

const limit = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
/** Moves or resizes one widget by whole cells, inside the board. */
export function adjust(cells: Cell[], id: string, by: Partial<Record<"x" | "y" | "w" | "h", number>>, least: [number, number] = [2, 1]) {
  const from = cells.find((cell) => cell.id === id)!;
  const w = limit(from.w + (by.w ?? 0), least[0], by.w ? COLUMNS - from.x : COLUMNS), h = limit(from.h + (by.h ?? 0), least[1], TALLEST);
  const next = { ...from, w, h, x: limit(from.x + (by.x ?? 0), 0, COLUMNS - w), y: Math.max(0, from.y + (by.y ?? 0)) };
  return cells.map((cell) => (cell.id === id ? next : cell));
}

/** On a phone the board is one list, so moving means trading places with a neighbour. */
export function swap(cells: Cell[], id: string, step: number) {
  const list = inOrder(cells), at = list.findIndex((cell) => cell.id === id), other = list[at + step];
  if (!other) return cells;
  const fit = (cell: Cell, to: Cell) => ({ ...cell, x: Math.min(to.x, COLUMNS - cell.w), y: to.y });
  return settle(cells.map((cell) => (cell.id === id ? fit(cell, other) : cell.id === other.id ? fit(cell, list[at]) : cell)));
}
