import { Canvas, Path2D, Text, View } from "nsh";
import { Document, Paragraph, HardBreak, History, RichEditorPlugin, createRichEditor, defineExtension, setTextSelection, type RichNodeJSON, type RichEditorSession } from "nsh/base";
import { dark, row } from "./palette";
import type { AgentSkill } from "./slash-commands";

export const skillCube = new Path2D("M7 1.3 12.2 4.1v5.8L7 12.7 1.8 9.9V4.1Z M1.8 4.1 7 7l5.2-2.9 M7 7v5.7");

// No Markdown shortcuts or HTML schema: chat text must remain literal.
export function skillEditor(text: string | RichNodeJSON, submit: () => void, colors: { text: string }, pickerKeys: RichEditorPlugin) {
  const skill = defineExtension({ name: "skill", node: { group: "inline", inline: true, atom: true, renderText: "{reference}",
    attrs: { name: { default: "" }, reference: { default: "" } } }, addNodeView: () => props =>
    <View hoverStyle={props.selected ? undefined : { backgroundColor: dark() ? "#404040" : "#eeeeee" }}
      style={{ ...row, gap: 4, paddingHorizontal: 2, borderRadius: 6, borderWidth: 1,
        backgroundColor: props.selected ? (dark() ? "#304765" : "#dbeafe") : "transparent",
        borderColor: props.selected ? "#93bbef" : "transparent" }}>
      <Canvas style={{ width: 14, height: 14 }} draw={ctx => {
        ctx.strokeStyle = colors.text; ctx.lineWidth = 1.25; ctx.lineJoin = "round"; ctx.stroke(skillCube);
      }} />
      <Text style={{ maxWidth: 180, numberOfLines: 1, fontWeight: "500", fontSize: 14, color: colors.text }}>{String(props.node.attrs.name)}</Text>
    </View> });
  const keys = new RichEditorPlugin("composerKeys").captureKeys(["Enter"], submit);
  keys.capturing = true;
  const paste = new RichEditorPlugin("plainPaste").handlePaste((_slice, clipboard) => {
    if (clipboard.text) editor.pasteText(clipboard.text);
    return true;
  });
  const editor: RichEditorSession = createRichEditor({ content: text, plugins: [paste], extensions: [defineExtension({ name: "composerShortcuts", priority: 2000, addProseMirrorPlugins: () => [keys, pickerKeys] }), Document, Paragraph, defineExtension({ name: "text", node: { group: "inline" } }), HardBreak, History, skill] });
  return editor;
}

function skillText(doc: RichNodeJSON): string {
  if (doc.type === "skill") return String(doc.attrs?.reference);
  if (doc.type === "hardBreak") return "\n";
  return doc.text ?? (doc.content ?? []).map(skillText).join(doc.type === "doc" ? "\n" : "");
}

// Persist only picked ranges, not editor state or markup. Validate against the
// saved text; old drafts and user-typed references never create nodes.
export type Picked = { at: number; name: string; reference: string };
export function skillDraft(doc: RichNodeJSON) {
  const picks: Picked[] = [];
  let text = "", first = true;
  for (const block of doc.content ?? []) {
    if (!first) text += "\n";
    first = false;
    for (const node of block.content ?? []) {
      const value = skillText(node);
      if (node.type === "skill") picks.push({ at: text.length, name: String(node.attrs?.name), reference: value });
      text += value;
    }
  }
  return { text, picks };
}
export function restoredDoc(text: string, picks: Picked[]): RichNodeJSON | undefined {
  const content: RichNodeJSON[] = [];
  let inline: RichNodeJSON[] = [], offset = 0;
  const append = (s: string) => s.split("\n").forEach((line, i) => {
    if (i) { content.push({ type: "paragraph", content: inline }); inline = []; }
    if (line) inline.push({ type: "text", text: line });
  });
  for (const p of picks) {
    if (!p || !Number.isSafeInteger(p.at) || p.at < offset || typeof p.reference !== "string" || !p.reference || p.reference.includes("\n") || typeof p.name !== "string" || !text.startsWith(p.reference, p.at)) return;
    append(text.slice(offset, p.at)); inline.push({ type: "skill", attrs: { name: p.name, reference: p.reference } }); offset = p.at + p.reference.length;
  }
  append(text.slice(offset)); content.push({ type: "paragraph", content: inline });
  return { type: "doc", content };
}

export function textOffset(doc: RichNodeJSON, pos: number) {
  let at = 0, start = 1;
  for (const block of doc.content ?? []) {
    for (const node of block.content ?? []) {
      const text = skillText(node), size = node.type === "text" ? text.length : 1;
      if (pos < start + size) return at + Math.max(0, pos - start);
      start += size; at += text.length;
    }
    if (pos <= start) return at;
    start += 2; at++;
  }
  return at;
}

export function pickSkill(editor: RichEditorSession, end: number, skill: AgentSkill) {
  // A picker query occupies the edited line, including its slash. Map serialized
  // offsets back through atoms and paragraph boundaries before replacing it.
  const blocks = editor.doc.content ?? [];
  let pos = 1, offset = 0, line = 1;
  for (const block of blocks) {
    for (const node of block.content ?? []) {
      const value = skillText(node);
      if (offset + value.length >= end) {
        pos += end - offset;
        editor.dispatch({ steps: [], meta: { "closeHistory$": true } });
        editor.run(setTextSelection(line, pos));
        const inserted = editor.insertContent([{ type: "skill", attrs: { name: skill.name, reference: skill.reference } }, { type: "text", text: " " }]);
        if (inserted) editor.dispatch({ steps: [], meta: { "closeHistory$": true } });
        return inserted;
      }
      pos += node.type === "text" ? value.length : 1;
      offset += value.length;
      if (node.type === "hardBreak") line = pos;
    }
    pos += 2; offset++; line = pos;
  }
  return false;
}
