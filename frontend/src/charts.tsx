import { useState } from "react";
import type { ReactNode } from "react";
import { cssVars } from "./ui";

/** Every chart carries the same numbers as a table for screen readers and printing. */
function Figure({ title, note, header, rows, children }: {
  title: string;
  note?: string;
  header: string[];
  rows: (string | number)[][];
  children: ReactNode;
}) {
  return (
    <figure className="chart">
      <figcaption><h3>{title}</h3>{note && <p>{note}</p>}</figcaption>
      {children}
      <details>
        <summary>View as a table</summary>
        <div className="table-wrap"><table>
          <thead><tr>{header.map((cell) => <th scope="col" key={cell}>{cell}</th>)}</tr></thead>
          <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, n) => <td key={n}>{cell}</td>)}</tr>)}</tbody>
        </table></div>
      </details>
    </figure>
  );
}

/** Whole-number ticks from zero to at least the largest value. */
function ticks(max: number) {
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((size) => max / size <= 4) ?? Math.ceil(max / 4);
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

export function Columns({ title, note, label, unit, data, mark }: {
  title: string;
  note?: string;
  label: string;
  unit: string;
  data: { name: string; detail?: string; value: number }[];
  mark?: { at: number; text: string };
}) {
  const [active, setActive] = useState<number>();
  const scale = ticks(Math.max(1, ...data.map((d) => d.value)));
  const top = scale.at(-1)!;
  return (
    <Figure title={title} note={note} header={[label, unit]} rows={data.map((d) => [d.detail ?? d.name, d.value])}>
      <div className="columns" onPointerLeave={() => setActive(undefined)}>
        <div className="columns-axis" aria-hidden="true">{scale.map((n) => <span key={n} style={{ bottom: (n / top) * 100 + "%" }}>{n}</span>)}</div>
        <div className="columns-plot">
          {scale.map((n) => <i key={n} className="grid-line" style={{ bottom: (n / top) * 100 + "%" }} />)}
          {data.map((d, i) => (
            <div key={d.name} className="column" onPointerEnter={() => setActive(i)}>
              <b style={cssVars({ "--size": (d.value / top) * 100 + "%" })} />
              {active === i && <span className="chart-tip" role="presentation"><strong>{d.value}</strong> {d.detail ?? d.name}</span>}
            </div>
          ))}
          {mark && <div className="reference" style={{ left: mark.at + "%" }}><span className={mark.at > 60 ? "before" : ""}>{mark.text}</span></div>}
        </div>
        <div className="columns-names" aria-hidden="true">{data.map((d) => <span key={d.name}>{d.name}</span>)}</div>
      </div>
    </Figure>
  );
}

export function Bars({ title, note, label, data }: {
  title: string;
  note?: string;
  label: string;
  data: { name: string; value: number | null; detail?: string }[];
}) {
  return (
    <Figure title={title} note={note} header={[label, "Average", "Detail"]} rows={data.map((d) => [d.name, d.value == null ? "Not marked" : d.value + "%", d.detail ?? ""])}>
      <ul className="bars">
        {data.map((d, i) => (
          <li key={i} title={d.detail}>
            <span>{d.name}</span>
            <div><b style={{ width: Math.max(0, d.value ?? 0) + "%" }} /></div>
            <strong>{d.value == null ? "—" : Math.round(d.value) + "%"}</strong>
          </li>
        ))}
      </ul>
    </Figure>
  );
}

export function Trend({ title, note, data }: { title: string; note?: string; data: { name: string; when: string; value: number }[] }) {
  const [active, setActive] = useState<number>();
  const x = (i: number) => (data.length === 1 ? 50 : (i / (data.length - 1)) * 100);
  const shown = active ?? data.length - 1;
  return (
    <Figure title={title} note={note} header={["Assessment", "Submitted", "Score"]} rows={data.map((d) => [d.name, d.when, d.value + "%"])}>
      <div className="trend" onPointerLeave={() => setActive(undefined)} onPointerMove={(event) => {
        const box = event.currentTarget.querySelector(".trend-plot")!.getBoundingClientRect();
        const at = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
        setActive(Math.round(at * (data.length - 1)));
      }}>
        <div className="columns-axis" aria-hidden="true">{[0, 50, 100].map((n) => <span key={n} style={{ bottom: n + "%" }}>{n}%</span>)}</div>
        <div className="trend-plot">
          {[0, 50, 100].map((n) => <i key={n} className="grid-line" style={{ bottom: n + "%" }} />)}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={data.map((d, i) => `${x(i)},${100 - d.value}`).join(" ")} vectorEffect="non-scaling-stroke" />
          </svg>
          {active !== undefined && <i className="crosshair" style={{ left: x(active) + "%" }} />}
          <i className="trend-dot" style={{ left: x(shown) + "%", bottom: data[shown].value + "%" }} />
          <span className="chart-tip" style={{ left: `clamp(70px, ${x(shown)}%, calc(100% - 70px))`, bottom: data[shown].value + "%" }}><strong>{data[shown].value}%</strong> {data[shown].name}</span>
        </div>
      </div>
    </Figure>
  );
}

/** One whole split into its attendance statuses. */
export function StatusBar({ parts }: { parts: { name: string; value: number; tone: string }[] }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const text = parts.filter((part) => part.value).map((part) => `${part.value} ${part.name.toLowerCase()}`).join(", ");
  return (
    <div className="status-bar" role="img" aria-label={text || "No sessions recorded"} title={text}>
      {total > 0 && parts.filter((part) => part.value).map((part) => <i key={part.name} className={"tone-" + part.tone} style={{ flexGrow: part.value }} />)}
    </div>
  );
}
