type Page = { title: string; html: string; state: unknown; revision: number; submitted: boolean };
export function parsePage(raw: string): Page | null {
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || !("title" in v) || typeof v.title !== "string"
      || !("html" in v) || typeof v.html !== "string" || !("state" in v)
      || !("revision" in v) || typeof v.revision !== "number" || !Number.isSafeInteger(v.revision) || v.revision < 1
      || !v.title.trim() || !v.html.trim()
      || !("submitted_id" in v) || !(v.submitted_id === null || typeof v.submitted_id === "string")) return null;
    return { title: v.title, html: v.html, state: v.state, revision: v.revision, submitted: v.submitted_id !== null };
  } catch { return null; }
}
