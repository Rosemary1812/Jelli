export type MediaFile = { origin?: "attachment"; missing?: boolean; id: string; name: string; path: string; kind: "image" | "video" | "audio" | "file"; size: number };
function isFile(value: unknown): value is MediaFile {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string" &&
    "name" in value && typeof value.name === "string" && "path" in value && typeof value.path === "string" && (value.path.startsWith("/") || /^(?:\\\\\?\\)?[a-zA-Z]:[\\/]/.test(value.path)) &&
    "kind" in value && (value.kind === "image" || value.kind === "video" || value.kind === "audio" || value.kind === "file") &&
    "size" in value && typeof value.size === "number" && Number.isFinite(value.size) && value.size >= 0;
}
export function readFileGroup(data: string): { files: MediaFile[]; damaged: number } {
  try {
    const value: unknown = JSON.parse(data);
    if (typeof value === "object" && value !== null && "files" in value && Array.isArray(value.files)) {
      const files = value.files.filter(isFile);
      return { files, damaged: value.files.length - files.length };
    }
  } catch {}
  return { files: [], damaged: 1 };
}
export function parseFiles(data: string): MediaFile[] {
  const { files, damaged } = readFileGroup(data);
  if (damaged) throw new Error("展示记录损坏");
  return files;
}
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
