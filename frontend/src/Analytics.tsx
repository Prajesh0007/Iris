import { ArrowLeft, Download } from "lucide-react";
import { download, useData } from "./api";
import { Bars, Columns } from "./charts";
import { Similar } from "./ExamTools";
import { Empty, Loading, Stat } from "./ui";

type Report = {
  title: string; passPercent: number; started: number; submitted: number; pending: number;
  average: number | null; median: number | null; highest: number | null; lowest: number | null; passRate: number | null;
  distribution: number[]; leftPage: number;
  questions: { question: string; type: string; points: number; answered: number; marked: number; averagePercent: number | null }[];
};

export default function Analytics({ id, back }: { id: string; back: () => void }) {
  const { data, error } = useData<Report>("exams/" + id + "/analytics");
  const marked = data ? data.submitted - data.pending : 0;
  const hardest = data?.questions.filter((q) => q.averagePercent != null).sort((a, b) => a.averagePercent! - b.averagePercent!)[0];
  return (
    <div className="stack">
      <div className="row">
        <button onClick={back}><ArrowLeft />Back</button>
        <button disabled={!data?.submitted} onClick={() => download("exams/" + id + "/export")}><Download />Download results (CSV)</button>
      </div>
      {error && <div role="alert">{error}</div>}
      {!data && !error && <Loading />}
      {data && <>
        <h2>{data.title}</h2>
        {!data.submitted ? <Empty title="No submissions yet">Scores and question analysis appear after the first student submits.</Empty> : <>
          <div className="stats">
            <Stat label="Average" value={data.average} suffix="%" note={data.median == null ? undefined : "Median " + data.median + "%"} />
            <Stat label="Passed" value={data.passRate} suffix="%" note={"Pass mark " + data.passPercent + "%"} />
            <Stat label="Submitted" value={data.submitted} note={data.started + " started"} />
            <Stat label="Waiting for marks" value={data.pending} note={data.leftPage ? data.leftPage + " left the page during the exam" : undefined} />
          </div>
          {marked > 0 && (
            <section className="panel">
              <Columns
                title="How scores are spread"
                note={`${marked} marked ${marked === 1 ? "submission" : "submissions"}, ${data.lowest === data.highest ? "at " + data.lowest : `from ${data.lowest}% to ${data.highest}`}%.`}
                label="Score" unit="Students"
                data={data.distribution.map((value, i) => ({ name: String(i * 10), detail: `${i * 10} to ${i === 9 ? 100 : i * 10 + 9}%`, value }))}
                mark={{ at: data.passPercent, text: "Pass mark " + data.passPercent + "%" }}
              />
            </section>
          )}
          <section className="panel">
            <Bars
              title="How each question went"
              note={hardest ? `Lowest average: “${hardest.question}” at ${hardest.averagePercent}%.` : "Averages appear once responses are marked."}
              label="Question"
              data={data.questions.map((q, i) => ({ name: i + 1 + ". " + q.question, value: q.averagePercent, detail: `${q.answered} answered, ${q.marked} marked, ${q.points} points` }))}
            />
          </section>
          {data.questions.some((q) => q.type === "coding") && <Similar id={id} />}
        </>}
      </>}
    </div>
  );
}
