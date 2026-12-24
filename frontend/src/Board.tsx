import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent, ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronsDownUp, ChevronsUpDown, FoldHorizontal, UnfoldHorizontal, X } from "lucide-react";
import { adjust, COLUMNS, GAP, inOrder, ROW, settle, swap } from "./grid";
import type { Cell } from "./grid";

export type Widget = { title: string; size: [number, number]; least?: [number, number]; tone?: "filled"; render: () => ReactNode };
type Hold = { id: string; mode: "move" | "resize"; from: Cell[]; startX: number; startY: number; dx: number; dy: number };

/** Widgets on a grid. While arranging, drag one and its neighbours move aside; every move also has a button. */
export function Board({ cells, widgets, arranging, change, remove }: {
  cells: Cell[];
  widgets: Record<string, Widget>;
  arranging: boolean;
  change: (cells: Cell[]) => void;
  remove: (id: string) => void;
}) {
  const board = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(0);
  const [hold, setHold] = useState<Hold>();
  const [live, setLive] = useState<Cell[]>();
  const [chosen, choose] = useState("");
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    measure(board.current!.clientWidth);
    watch.observe(board.current!);
    return () => watch.disconnect();
  }, []);
  // Below this width twelve columns are too narrow to read, so the widgets become a list.
  const wide = width >= 860;
  const step = (width + GAP) / COLUMNS, rise = ROW + GAP;
  const shown = live ?? cells;
  const rows = Math.max(1, ...shown.map((cell) => cell.y + cell.h));
  const box = (cell: Cell): CSSProperties => ({ transform: `translate(${cell.x * step}px, ${cell.y * rise}px)`, width: cell.w * step - GAP, height: cell.h * rise - GAP });
  const leastOf = (id: string) => widgets[id].least ?? [2, 1] as [number, number];

  function begin(event: PointerEvent, id: string, mode: Hold["mode"]) {
    if (!arranging || event.button) return;
    choose(id);
    if (!wide) return;
    event.preventDefault(); event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    setHold({ id, mode, from: cells, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 });
  }
  function drag(event: PointerEvent) {
    if (!hold) return;
    const dx = event.clientX - hold.startX, dy = event.clientY - hold.startY;
    const by = hold.mode === "move" ? { x: Math.round(dx / step), y: Math.round(dy / rise) } : { w: Math.round(dx / step), h: Math.round(dy / rise) };
    setHold({ ...hold, dx, dy });
    setLive(settle(adjust(hold.from, hold.id, by, leastOf(hold.id)), hold.id));
  }
  function drop(keep: boolean) {
    if (hold && live && keep) change(settle(live));
    setHold(undefined); setLive(undefined);
  }
  const nudge = (by: Parameters<typeof adjust>[2]) => change(settle(settle(adjust(cells, chosen, by, leastOf(chosen)), chosen)));
  const picked = arranging ? cells.find((cell) => cell.id === chosen) : undefined;
  const held = hold && shown.find((cell) => cell.id === hold.id);
  const list = inOrder(cells), place = list.findIndex((cell) => cell.id === chosen);
  const tool = (label: string, Icon: typeof X, act: () => void, disabled = false) => (
    <button type="button" className="icon-button" aria-label={`${label}: ${widgets[chosen].title}`} title={label} disabled={disabled} onClick={act}><Icon aria-hidden="true" /></button>
  );
  return (
    <>
      {arranging && (
        <div className="board-tools" role="toolbar" aria-label="Arrange the chosen card">
          {!picked ? <small>{wide ? "Drag a card to move it, or pull its corner to resize it. Choose one to use buttons instead." : "Choose a card to move or remove it."}</small> : <>
            <strong>{widgets[chosen].title}</strong>
            {wide ? <>
              {tool("Move left", ArrowLeft, () => nudge({ x: -1 }), picked.x === 0)}
              {tool("Move right", ArrowRight, () => nudge({ x: 1 }), picked.x + picked.w === COLUMNS)}
              {tool("Move up", ArrowUp, () => change(swap(cells, chosen, -1)), !place)}
              {tool("Move down", ArrowDown, () => change(swap(cells, chosen, 1)), place === list.length - 1)}
              {tool("Narrower", FoldHorizontal, () => nudge({ w: -1 }), picked.w <= leastOf(chosen)[0])}
              {tool("Wider", UnfoldHorizontal, () => nudge({ w: 1 }), picked.x + picked.w === COLUMNS)}
              {tool("Shorter", ChevronsDownUp, () => nudge({ h: -1 }), picked.h <= leastOf(chosen)[1])}
              {tool("Taller", ChevronsUpDown, () => nudge({ h: 1 }), picked.h === 6)}
            </> : <>
              {tool("Move up", ArrowUp, () => change(swap(cells, chosen, -1)), !place)}
              {tool("Move down", ArrowDown, () => change(swap(cells, chosen, 1)), place === list.length - 1)}
            </>}
            {tool("Remove", X, () => { choose(""); remove(chosen); })}
          </>}
        </div>
      )}
      <div ref={board} className={"board" + (wide ? "" : " as-list") + (arranging ? " arranging" : "") + (hold ? " holding" : "")} style={wide ? { height: rows * rise - GAP } : undefined}>
        {wide && held && <div className="board-slot" style={box(held)} aria-hidden="true" />}
        {/* Reading order follows the board, whatever order the widgets were added in. */}
        {inOrder(cells).map(({ id }) => {
          const cell = shown.find((item) => item.id === id)!, widget = widgets[id], mine = hold?.id === id;
          const start = mine && hold.from.find((item) => item.id === id)!;
          return (
            <section
              key={id} aria-label={widget.title} data-widget={id}
              className={"widget" + (widget.tone ? " " + widget.tone : "") + (mine ? " held " + hold.mode : "") + (arranging && chosen === id ? " chosen" : "")}
              style={!wide ? undefined : start && hold!.mode === "move" ? { ...box(start), transform: `translate(${start.x * step + hold!.dx}px, ${start.y * rise + hold!.dy}px) rotate(1.6deg) scale(1.015)` } : box(cell)}
              onPointerDown={(event) => begin(event, id, "move")} onPointerMove={drag} onPointerUp={() => drop(true)} onPointerCancel={() => drop(false)}
            >
              {/* While arranging, links and buttons inside a card must not react. */}
              <div className="widget-body" inert={arranging}>{widget.render()}</div>
              {arranging && <button type="button" className="widget-pick" aria-pressed={chosen === id} aria-label={"Arrange " + widget.title} onClick={() => choose(id)} />}
              {arranging && wide && <span className="widget-corner" aria-hidden="true" onPointerDown={(event) => begin(event, id, "resize")} onPointerMove={(event) => { event.stopPropagation(); drag(event); }} onPointerUp={(event) => { event.stopPropagation(); drop(true); }} onPointerCancel={() => drop(false)} />}
            </section>
          );
        })}
      </div>
    </>
  );
}
