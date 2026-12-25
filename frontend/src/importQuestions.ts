/** Reads questions copied from a spreadsheet, or saved from one as CSV. */
export type Imported = {
  type: "mcq" | "multiple" | "exact" | "written"; questionText: string; points: number;
  options: string[]; selected: number[]; exactAnswer: string; category: string; difficulty: string;
};

export const template = [
  ["Question", "Type", "Points", "Correct", "Option A", "Option B", "Option C", "Option D", "Category", "Difficulty"],
  ["What is 2 + 2?", "Multiple choice", "1", "B", "3", "4", "5", "6", "Sums", "Foundation"],
  ["Which are prime?", "Select all", "2", "A, C", "2", "4", "5", "9", "Numbers", "Intermediate"],
  ["The capital of France", "Short answer", "1", "Paris", "", "", "", "", "Places", "Foundation"],
  ["Explain photosynthesis.", "Written", "5", "", "", "", "", "", "Biology", "Advanced"],
].map((row) => row.map((cell) => (/[",]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(",")).join("\r\n");

/** Cells copied from a spreadsheet are separated by tabs, saved ones by commas or, in some countries, semicolons. */
function cells(text: string) {
  const head = text.split(/\r?\n/, 1)[0];
  const separator = head.includes("\t") ? "\t" : head.split(";").length > head.split(",").length ? ";" : ",";
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const letter = text[i], row = rows.at(-1)!;
    if (quoted) {
      if (letter !== '"') row[row.length - 1] += letter;
      else if (text[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
      else quoted = false;
    } else if (letter === '"' && !row.at(-1)) quoted = true;
    else if (letter === separator) row.push("");
    else if (letter === "\n") rows.push([""]);
    else if (letter !== "\r") row[row.length - 1] += letter;
  }
  return rows.map((row) => row.map((cell) => cell.trim())).filter((row) => row.some(Boolean));
}

export type Person = { name: string; email: string; role: "student" | "teacher" };
export const peopleTemplate = "Name,Email,Role\r\nAda Lovelace,ada@school.example,Student\r\nAlan Turing,alan@school.example,Teacher";

export function readPeople(text: string): { people: Person[]; problems: string[] } {
  const [head = [], ...rows] = cells(text.replace(/^\uFEFF/, ""));
  const column = (pattern: RegExp) => head.findIndex((name) => pattern.test(name.toLowerCase()));
  const at = { name: column(/^(full )?name|^student/), email: column(/mail/), role: column(/^role|^type/) };
  if (at.name < 0 || at.email < 0) return { people: [], problems: ["The first row must name the columns, and two of them must be called Name and Email."] };
  const people = new Map<string, Person>(), problems: string[] = [];
  rows.forEach((row, n) => {
    const name = row[at.name] ?? "", email = (row[at.email] ?? "").toLowerCase(), role = (at.role < 0 ? "" : row[at.role] ?? "").toLowerCase();
    if (!name) problems.push(`Row ${n + 2}: the name is empty.`);
    else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) problems.push(`Row ${n + 2}: “${email}” isn’t an email address.`);
    else if (role && !/^(student|teacher)s?$/.test(role)) problems.push(`Row ${n + 2}: the role must be student or teacher.`);
    else if (people.has(email)) problems.push(`Row ${n + 2}: ${email} is listed twice.`);
    else people.set(email, { name: name.slice(0, 200), email, role: role.startsWith("teacher") ? "teacher" : "student" });
  });
  return { people: [...people.values()], problems };
}

export function readQuestions(text: string): { questions: Imported[]; problems: string[] } {
  const [head = [], ...rows] = cells(text.replace(/^\uFEFF/, ""));
  const names = head.map((name) => name.toLowerCase());
  const column = (pattern: RegExp) => names.findIndex((name) => pattern.test(name));
  const at = { question: column(/^(question|prompt)/), type: column(/^type|^response/), points: column(/^(point|mark)/), correct: column(/^(correct|answer)/), category: column(/^(category|topic)/), difficulty: column(/^(difficulty|level)/) };
  const choices = names.flatMap((name, n) => (/^option/.test(name) ? [n] : []));
  if (at.question < 0) return { questions: [], problems: ["The first row must name the columns, and one of them must be called Question."] };
  const questions: Imported[] = [], problems: string[] = [];
  rows.forEach((row, n) => {
    const get = (index: number) => (index < 0 ? "" : row[index] ?? "");
    const say = (problem: string) => { problems.push(`Row ${n + 2}: ${problem}`); };
    const questionText = get(at.question), correct = get(at.correct), kind = get(at.type).toLowerCase();
    const options = choices.map(get).filter(Boolean).slice(0, 6);
    const points = Number(get(at.points) || 1);
    if (!questionText) return say("the question is empty.");
    if (!Number.isInteger(points) || points < 1 || points > 100) return say("points must be a whole number from 1 to 100.");
    // A letter names a column. If an option itself is that letter, the option wins.
    const find = (part: string) => {
      const same = options.findIndex((option) => option.toLowerCase() === part.toLowerCase());
      return same >= 0 ? same : /^[a-f]$/i.test(part) ? part.toUpperCase().charCodeAt(0) - 65 : -1;
    };
    // The whole cell may be one option that contains a comma, so that is tried first.
    const whole = find(correct);
    const selected = [...new Set(whole >= 0 ? [whole] : correct.split(/[,;&]/).map((part) => part.trim()).filter(Boolean).map(find))].sort();
    const type = /all|multiple answer|checkbox/.test(kind) ? "multiple" : /multiple|choice|mcq|single/.test(kind) ? "mcq" : /short|exact/.test(kind) ? "exact" : /written|essay|long/.test(kind) ? "written"
      : options.length ? (selected.length > 1 ? "multiple" : "mcq") : correct ? "exact" : "written";
    if (type === "mcq" || type === "multiple") {
      if (options.length < 2) return say("add at least two options.");
      if (new Set(options).size < options.length) return say("two options are the same.");
      if (!selected.length || selected.some((index) => index < 0 || index >= options.length)) return say("“Correct” must name the right options, such as B or A, C.");
      if (type === "mcq" && selected.length > 1) return say("a multiple choice question has one correct option.");
      if (type === "multiple" && selected.length < 2) return say("a select-all question needs at least two correct options.");
    }
    if (type === "exact" && !correct) return say("add the accepted answer under “Correct”.");
    const level = get(at.difficulty).toLowerCase(), chooses = type === "mcq" || type === "multiple";
    questions.push({
      type, questionText: questionText.slice(0, 5000), points, options: chooses ? options.map((option) => option.slice(0, 200)) : ["", "", "", ""], selected: chooses ? selected : [],
      exactAnswer: type === "exact" ? correct.slice(0, 200) : "", category: get(at.category).slice(0, 120), difficulty: ["intermediate", "advanced"].includes(level) ? level : "foundation",
    });
  });
  return { questions, problems };
}
