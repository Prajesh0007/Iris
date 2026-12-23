import {
  Award, Bell, BookOpen, CalendarClock, CalendarDays, CheckCheck, ClipboardList, FileText, GraduationCap,
  LayoutGrid, MessagesSquare, NotebookPen, PanelTop, UserRound, Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type Page = "Overview" | "Exams" | "Interviews" | "Results" | "Grades" | "Assignments" | "Library" | "Notebook"
  | "Timetable" | "Calendar" | "Notices" | "Classes" | "Attendance" | "Notifications" | "Account";

export const pages: Record<Page, { Icon: LucideIcon; about: string; teacher?: string }> = {
  Overview: { Icon: LayoutGrid, about: "What needs your attention today." },
  Exams: { Icon: FileText, about: "Timed papers, with answers saved as you work.", teacher: "Write papers, watch progress and see how questions performed." },
  Interviews: { Icon: MessagesSquare, about: "Practise prompts and get your teacher’s feedback.", teacher: "Set prompts and give feedback on responses." },
  Results: { Icon: CheckCheck, about: "Your scores and feedback.", teacher: "Mark responses and publish feedback." },
  Grades: { Icon: Award, about: "Your report card for each semester.", teacher: "Every mark for a class in one table, with a final grade." },
  Assignments: { Icon: ClipboardList, about: "Coursework to hand in, with deadlines and grades.", teacher: "Set coursework, collect files and grade them." },
  Library: { Icon: BookOpen, about: "Learning materials shared with your classes.", teacher: "Share materials with a class, grouped by topic." },
  Notebook: { Icon: NotebookPen, about: "Private notes. Flip them as cards when you revise." },
  Timetable: { Icon: CalendarClock, about: "Your week, class by class.", teacher: "When and where each class meets." },
  Calendar: { Icon: CalendarDays, about: "Events, deadlines and exam openings in one place." },
  Notices: { Icon: PanelTop, about: "Announcements from your school.", teacher: "Post announcements to everyone or one class." },
  Classes: { Icon: Users, about: "The classes you belong to.", teacher: "Create classes and manage who is in them." },
  Attendance: { Icon: GraduationCap, about: "Your attendance in every class.", teacher: "Take the roll and follow attendance over time." },
  Notifications: { Icon: Bell, about: "Everything Iris has told you in the last 90 days." },
  Account: { Icon: UserRound, about: "Your password, signed-in devices and appearance." },
};

export const groups: { name: string; pages: Page[] }[] = [
  { name: "Today", pages: ["Overview"] },
  { name: "Assessment", pages: ["Exams", "Interviews", "Results", "Grades"] },
  { name: "Study", pages: ["Assignments", "Library", "Notebook"] },
  { name: "School", pages: ["Timetable", "Calendar", "Notices", "Classes", "Attendance"] },
];
/** Always visible in the bottom bar on a phone. The rest sit behind More. */
export const primary: Page[] = ["Overview", "Exams", "Assignments", "Calendar"];

export const address = (page: Page) => "#/" + page.toLowerCase();
export function pageFromAddress(hash = window.location.hash): Page {
  return (Object.keys(pages) as Page[]).find((page) => address(page) === hash) ?? "Overview";
}
