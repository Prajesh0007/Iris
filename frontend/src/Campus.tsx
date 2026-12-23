import Assignments from "./Assignments";
import Attendance from "./Attendance";
import Calendar from "./Calendar";
import Classes from "./Classes";
import Library from "./Library";
import Notices from "./Notices";

const sections = { Classes, Attendance, Calendar, Notices, Library, Assignments };

export default function Campus({ page, teacher }: { page: keyof typeof sections; teacher: boolean }) {
  const Section = sections[page];
  return <Section teacher={teacher} />;
}
