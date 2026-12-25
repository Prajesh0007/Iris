import { createContext, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Camera, Trash2 } from "lucide-react";
import { api, useData, because } from "./api";
import { useFeatures } from "./features";
import { Hold } from "./ui";

type Photos = { photos: Record<string, string>; reload: () => void };
const Shared = createContext<Photos>({ photos: {}, reload: () => {} });

/** Loads each photo address once, so a photo appears wherever its owner's name does. */
export function PhotoProvider({ children }: { children: ReactNode }) {
  const { data, reload } = useData<Record<string, string>>("photos");
  return <Shared.Provider value={{ photos: data ?? {}, reload }}>{children}</Shared.Provider>;
}

export function Avatar({ email, name, size = 34 }: { email?: string | null; name?: string | null; size?: number }) {
  const { photos } = useContext(Shared);
  const source = email ? photos[email.toLowerCase()] : undefined;
  // Decorative: the name is always written beside it.
  return source
    ? <img className="avatar" src={source} alt="" width={size} height={size} loading="lazy" />
    : <b className="avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.42 }}>{(name || email || "?")[0].toUpperCase()}</b>;
}

/** Redraws a picture as a JPEG small enough to send. This also removes the location a phone stores in it. */
export async function shrink(file: File, side: number, limit: number, square = false): Promise<string> {
  const picture = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => {
    throw Error("Iris can’t open that picture. Choose a JPEG or PNG.");
  });
  const { width, height } = picture;
  const short = Math.min(width, height);
  const scale = Math.min(1, side / (square ? short : Math.max(width, height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((square ? short : width) * scale);
  canvas.height = Math.round((square ? short : height) * scale);
  const ink = canvas.getContext("2d")!;
  ink.fillStyle = "#fff";
  ink.fillRect(0, 0, canvas.width, canvas.height);
  if (square) ink.drawImage(picture, (width - short) / 2, (height - short) / 2, short, short, 0, 0, canvas.width, canvas.height);
  else ink.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  for (let quality = 0.86; quality > 0.3; quality -= 0.14) {
    const data = canvas.toDataURL("image/jpeg", quality);
    // Base64 carries three bytes in every four characters.
    if (data.length * 0.75 <= limit) return data;
  }
  throw Error("That picture is too detailed to send. Choose a smaller one.");
}

export function PhotoField({ email, name }: { email: string; name: string }) {
  const { photos, reload } = useContext(Shared);
  const ready = useFeatures();
  const input = useRef<HTMLInputElement>(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const has = Boolean(photos[email.toLowerCase()]);
  async function change(task: () => Promise<unknown>) {
    wait(true); fail("");
    try { await task(); reload(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  if (!ready) return null;
  return (
    <div className="photo-field">
      <Avatar email={email} name={name} size={84} />
      <div className="stack">
        <small>Add one photo and Iris shows it beside your name everywhere, such as the attendance roll and your results. Only you, your teachers and administrators can see it.</small>
        <div className="tools">
          <input ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label="Photo file" onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void change(async () => api("photos/me", { data: await shrink(file, 320, 190_000, true) }));
          }} />
          <button type="button" disabled={busy} onClick={() => input.current?.click()}><Camera aria-hidden="true" />{has ? "Change photo" : "Add photo"}</button>
          {has && <Hold disabled={busy} hint="Hold to remove" ask="Remove your photo?" act={() => change(() => api("photos/me", {}, "DELETE"))}><Trash2 aria-hidden="true" />Remove</Hold>}
        </div>
        {error && <div role="alert">{error}</div>}
      </div>
    </div>
  );
}
