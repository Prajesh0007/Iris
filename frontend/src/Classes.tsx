import { locale } from "./language";
import { useState } from "react";
import { CalendarRange, CopyPlus, DoorOpen, Pencil, Share2, Trash2, Users } from "lucide-react";
import { useData } from "./api";
import { Polls } from "./Activities";
import { CopyClass, JoinClass, ShareClass } from "./ClassTools";
import { Discussion } from "./Discussion";
import { useFeatures } from "./features";
import { Avatar } from "./photos";
import { Records } from "./records";
import type { Row } from "./records";
import { Hold, Section, Tilt } from "./ui";

const day = (value: string) => new Date(value + "T00:00").toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
const emails = (value: string) => [...new Set(value.split(/[,;\s]+/).filter(Boolean).map((email) => email.toLowerCase()))];

function ClassForm({ row }: { row?: Row }) {
  const upgraded = useFeatures();
  const [students, set] = useState<string>(() => row?.students.map((s: Row) => s.email).join("\n") ?? "");
  const list = emails(students), wrong = list.filter((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
  return (
    <>
      <Section title="Class" about="How students and other teachers recognise it.">
        <label>Class name<input name="name" required maxLength={200} defaultValue={row?.name} /></label>
        {upgraded && <>
          <div className="split">
            <label>Subject (optional)<input name="subject" maxLength={120} defaultValue={row?.subject} placeholder="Computer science" /></label>
            <label>Section (optional)<input name="section" maxLength={40} defaultValue={row?.section} placeholder="B" /></label>
          </div>
          <label>Room (optional)<input name="room" maxLength={80} defaultValue={row?.room} placeholder="Lab 2" /></label>
          <label>About this class (optional)<textarea name="description" maxLength={2000} rows={3} defaultValue={row?.description} /></label>
        </>}
      </Section>
      {upgraded && (
        <Section title="Semester" about="Attendance is totalled for each semester, and the dates set how much of the calendar students see.">
          <label>Semester (optional)<input name="term" maxLength={80} list="known-terms" defaultValue={row?.term} placeholder="Semester 3" /><datalist id="known-terms">{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={"Semester " + n} />)}</datalist></label>
          <div className="split">
            <label>Starts on (optional)<input type="date" name="startsOn" defaultValue={row?.startsOn ?? ""} /></label>
            <label>Ends on (optional)<input type="date" name="endsOn" defaultValue={row?.endsOn ?? ""} /></label>
          </div>
          <label>Minimum attendance (%)<input type="number" name="minimum" min="0" max="100" required defaultValue={row?.minimum ?? 75} /><small>Students are warned when they fall below this, and told how many sessions they need.</small></label>
        </Section>
      )}
      <Section title="Students" about="Paste a list from a spreadsheet or type addresses. Students can be added before they register.">
        <label>Student emails, separated by commas or new lines<textarea name="students" required rows={8} spellCheck={false} value={students} onChange={(e) => set(e.target.value)} /></label>
        <small aria-live="polite">{list.length} {list.length === 1 ? "student" : "students"}{wrong.length > 0 && `. Check ${wrong.slice(0, 3).join(", ")}`}</small>
      </Section>
    </>
  );
}

function facts(row: Row) {
  return [[row.subject, row.section && "Section " + row.section].filter(Boolean).join(", "), row.term].filter(Boolean).join(". ");
}

export default function Classes({ teacher }: { teacher: boolean }) {
  const totals = useData<Row[]>("attendance/summary");
  const upgraded = useFeatures();
  const [sharing, share] = useState<Row>();
  const [joins, count] = useState(0);
  const [copying, copy] = useState<Row>();
  return (
    <>
    {!teacher && upgraded && <JoinClass joined={() => { count(joins + 1); totals.reload(); }} />}
    {upgraded && <Polls key={"polls" + joins} teacher={teacher} />}
    <Records
      key={joins} path="classes" noun="class" Icon={Users} teacher={teacher} refresh={totals.reload}
      empty={teacher ? "Add a class to share work with it and take attendance." : "Join a class with the code from your teacher, or wait until they add you."}
      text={(row) => [row.name, row.subject, row.section, row.room, row.term, ...(row.students ?? []).flatMap((s: Row) => [s.email, s.name])].join(" ")}
      form={(row) => <ClassForm row={row} />}
      body={(f) => ({
        name: f.get("name"), students: emails(String(f.get("students"))),
        ...(f.has("minimum") ? {
          subject: f.get("subject"), section: f.get("section"), room: f.get("room"), description: f.get("description"), term: f.get("term"),
          startsOn: f.get("startsOn") || null, endsOn: f.get("endsOn") || null, minimum: Number(f.get("minimum")),
        } : {}),
      })}
    >
      {(rows, { edit, remove, reload }) => (<>
        {copying && <CopyClass row={copying} close={() => copy(undefined)} done={() => { copy(undefined); reload(); }} />}
        {sharing && <ShareClass row={sharing} close={() => share(undefined)} changed={reload} />}
        <div className="cards">
          {rows.map((row) => {
            const records = (totals.data ?? []).filter((total) => total.classId === row.id);
            const counted = records.reduce((sum, r) => sum + r.total - r.excused, 0), attended = records.reduce((sum, r) => sum + r.present + r.late, 0);
            const rate = counted ? Math.round((attended * 100) / counted) : null;
            return (
              <Tilt key={row.id} className="class-card">
                {facts(row) && <span className="subject">{facts(row)}</span>}
                <h2>{row.name}</h2>
                {row.description && <p className="clamp">{row.description}</p>}
                <ul className="meta">
                  {row.room && <li><DoorOpen aria-hidden="true" />{row.room}</li>}
                  {(row.startsOn || row.endsOn) && <li><CalendarRange aria-hidden="true" />{row.startsOn ? day(row.startsOn) : "Now"} to {row.endsOn ? day(row.endsOn) : "open end"}</li>}
                  {teacher && row.teachers?.length > 0 && <li><Users aria-hidden="true" />Shared with {row.teachers.map((t: Row) => t.name).join(", ")}</li>}
                  {!teacher && <li><Users aria-hidden="true" />{row.size} {row.size === 1 ? "student" : "students"}</li>}
                </ul>
                <div className="row"><small>{teacher ? "Class attendance" : "Your attendance"}</small><strong>{rate == null ? "Not taken yet" : rate + "%"}{rate != null && rate < row.minimum && <span className="pill warning">Below {row.minimum}%</span>}</strong></div>
                {teacher && <>
                  <div className="faces" aria-hidden="true">{row.students.slice(0, 6).map((s: Row) => <Avatar key={s.email} email={s.email} name={s.name} size={30} />)}{row.students.length > 6 && <span>+{row.students.length - 6}</span>}</div>
                  <details>
                    <summary>{row.students.length} {row.students.length === 1 ? "student" : "students"}</summary>
                    <ul>{row.students.map((s: Row) => {
                      const own = records.find((r) => r.email.toLowerCase() === s.email.toLowerCase());
                      return <li className="person" key={s.email}><Avatar email={s.email} name={s.name} /><span>{s.name ?? s.email}<small>{s.name ? s.email : "Hasn’t registered yet"}</small></span>{own?.rate != null && <strong>{Math.round(own.rate)}%</strong>}</li>;
                    })}</ul>
                  </details>
                  {!row.locked && <div className="row">
                    <button aria-label={"Edit " + row.name} onClick={() => edit(row)}><Pencil aria-hidden="true" />Edit class</button>
                    {upgraded && <button aria-label={"Share " + row.name} onClick={() => share(row)}><Share2 aria-hidden="true" />Share</button>}
                    {upgraded && <button aria-label={"Copy " + row.name + " to a new semester"} onClick={() => copy(row)}><CopyPlus aria-hidden="true" />New semester</button>}
                    <Hold className="icon-button" aria-label={"Delete " + row.name} ask="Delete this class? A class with attendance or shared work is kept." act={() => remove(row)}><Trash2 aria-hidden="true" /></Hold>
                  </div>}
                </>}
                <Discussion topic="class" id={row.id} count={row.messages} />
              </Tilt>
            );
          })}
        </div>
      </>)}
    </Records>
    </>
  );
}
