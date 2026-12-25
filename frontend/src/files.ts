import { isPicture } from "./records";

/** Pictures and PDFs can be shown on the page, so a teacher can comment on them. */
export const canAnnotate = (name?: string | null) => isPicture(name) || /\.pdf$/i.test(name ?? "");
