import { useState } from "react";
import { MessageCircle, Trash2 } from "lucide-react";
import { api, useData, when, because } from "./api";
import { useFeatures } from "./features";
import { Avatar } from "./photos";
import { Loading } from "./ui";

type Post = { id: string; body: string; at: string; name: string; teacher: boolean; mine: boolean; email: string | null; removable: boolean };

function Thread({ path }: { path: string }) {
  const { data, error, reload } = useData<Post[]>(path);
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <div className="stack thread">
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!data && !error && <Loading />}
      {data?.length === 0 && <small>No questions yet. Everyone who can see this can read and answer.</small>}
      {data && data.length > 0 && (
        <ul>{data.map((post) => (
          <li key={post.id} className={post.teacher ? "from-teacher" : ""}>
            <Avatar email={post.email} name={post.name} size={32} />
            <div>
              <small><strong>{post.mine ? "You" : post.name}</strong>{post.teacher && ", teacher"}, {when(post.at)}</small>
              <p>{post.body}</p>
            </div>
            {post.removable && <button type="button" className="icon-button" aria-label={"Remove message from " + (post.mine ? "you" : post.name)} onClick={async () => {
              if (!confirm("Remove this message for everyone?")) return;
              try { fail(""); await api("discussion/" + post.id, {}, "DELETE"); reload(); } catch (problem) { fail(because(problem)); }
            }}><Trash2 aria-hidden="true" /></button>}
          </li>
        ))}</ul>
      )}
      <form className="thread-form" onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        wait(true); fail("");
        try { await api(path, { body: new FormData(form).get("body") }); form.reset(); reload(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        <label>Your question or answer<textarea name="body" required maxLength={2000} rows={2} /></label>
        <button disabled={busy}>Send</button>
      </form>
    </div>
  );
}

/** Questions beside an assignment, a resource or a class. The messages load when it is opened. */
export function Discussion({ topic, id, count }: { topic: "task" | "note" | "class"; id: string; count?: number }) {
  const upgraded = useFeatures();
  const [open, show] = useState(false);
  if (!upgraded) return null;
  return (
    <details className="discussion" onToggle={(event) => { if (event.target === event.currentTarget) show(event.currentTarget.open); }}>
      <summary><MessageCircle aria-hidden="true" />Questions and answers{count ? ` (${count})` : ""}</summary>
      {open && <Thread path={`discussion/${topic}/${id}`} />}
    </details>
  );
}
