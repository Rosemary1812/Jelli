// Real browser editor for the preview's NSH RichEditor subset. The production
// client continues to use NSH; this adapter runs only in the simulated board.
import { createEffect, createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { closeHistory, history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { baseKeymap } from "prosemirror-commands";

export const Document = { name: "doc", node: { content: "paragraph+" } };
export const Paragraph = { name: "paragraph", node: { content: "inline*", group: "block", toDOM: () => ["p", 0], parseDOM: [{ tag: "p" }] } };
export const HardBreak = { name: "hardBreak", node: { group: "inline", inline: true, selectable: false, leafText: () => "\n", toDOM: () => ["br"], parseDOM: [{ tag: "br" }] } };
export const History = { name: "history", addProseMirrorPlugins: () => [history(), keymap({ "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo })] };
export const defineExtension = extension => extension;
export const setTextSelection = (from, to = from) => (state, dispatch) => {
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  return true;
};

export class RichEditorPlugin {
  constructor(name) {
    this.name = name;
    this.capturing = false;
  }
  captureKeys(keys, handler) {
    this.keys = keys;
    this.keyHandler = handler;
    return this;
  }
  handlePaste(handler) {
    this.pasteHandler = handler;
    return this;
  }
}

function nodeSpec(extension) {
  const spec = { ...extension.node };
  // Atom extension text is serialized by app/skill-editor.tsx. The preview's
  // DOM representation is an actual non-editable inline node, not plain text.
  if (spec.renderText) {
    const renderText = spec.renderText;
    delete spec.renderText;
    const serialized = node => renderText.replace(/\{([^}]+)\}/g, (_, key) => node.attrs[key] ?? "");
    spec.leafText = serialized;
    spec.toDOM ??= node => ["span", { "data-node-type": node.type.name }, serialized(node)];
  }
  return spec;
}

export function createRichEditor({ content, extensions = [], plugins = [] }) {
  const nodes = Object.fromEntries(extensions.filter(e => e.node).map(e => [e.name, nodeSpec(e)]));
  const schema = new Schema({ nodes, topNode: "doc" });
  const blocks = text => text.replace(/\r\n?/g, "\n").split("\n").map(line =>
    schema.nodes.paragraph.create(null, line ? schema.text(line) : null));
  const doc = typeof content === "string" ? schema.topNodeType.create(null, blocks(content)) : schema.nodeFromJSON(content);
  const all = [...extensions.flatMap(e => e.addProseMirrorPlugins?.() || []), ...plugins];
  const shortcuts = all.filter(p => p instanceof RichEditorPlugin);
  let state = EditorState.create({
    schema, doc,
    plugins: [...all.filter(p => !(p instanceof RichEditorPlugin)), keymap({
      "Shift-Enter": (state, dispatch) => {
        dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hardBreak.create()));
        return true;
      },
      ...baseKeymap,
    })],
  });
  let view, notify;
  const apply = transaction => {
    const previous = state;
    state = state.apply(transaction);
    view?.updateState(state);
    notify?.(state, previous);
  };
  const session = {
    get doc() { return state.doc.toJSON(); },
    focus() { view?.focus(); },
    blur() { view?.dom.blur(); },
    dispatch({ steps = [], meta = {} }) {
      if (steps.length) throw new Error("Preview RichEditor supports transactions through its editor commands");
      let tr = state.tr;
      for (const [key, value] of Object.entries(meta)) {
        tr = key === "closeHistory$" ? closeHistory(tr) : tr.setMeta(key, value);
      }
      apply(tr);
    },
    run(command) { return command(state, apply); },
    insertContent(content) {
      const tr = state.tr.replaceSelection(new Slice(Fragment.fromArray(content.map(node => schema.nodeFromJSON(node))), 0, 0));
      if (!tr.docChanged) return false;
      apply(tr);
      return true;
    },
    pasteText(text) {
      if (text) apply(state.tr.replaceSelection(new Slice(Fragment.fromArray(blocks(text)), 1, 1)));
    },
    mount(host, attributes, onUpdate, onComposition) {
      notify = onUpdate;
      const nodeViews = Object.fromEntries(extensions.filter(e => e.addNodeView).map(extension => [
        extension.name, node => {
          const dom = document.createElement("span");
          dom.style.cssText = "display:inline-block;vertical-align:middle";
          dom.contentEditable = "false";
          dom.dataset.nodeType = node.type.name;
          if (node.attrs.name) dom.dataset.nodeName = node.attrs.name;
          const [current, setCurrent] = createSignal(node.toJSON());
          const [selected, setSelected] = createSignal(false);
          const Component = extension.addNodeView();
          const dispose = render(() => <Component node={current()} selected={selected()} />, dom);
          return {
            dom,
            update(next) {
              if (next.type !== node.type) return false;
              setCurrent(next.toJSON());
              if (next.attrs.name) dom.dataset.nodeName = next.attrs.name;
              return true;
            },
            selectNode() { setSelected(true); },
            deselectNode() { setSelected(false); },
            ignoreMutation() { return true; },
            destroy() { dispose(); },
          };
        },
      ]));
      view = new EditorView(host, {
        state, attributes, nodeViews, dispatchTransaction: apply,
        handleKeyDown(_, event) {
          if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
          const plugin = shortcuts.find(p => p.capturing && p.keys?.includes(event.key));
          if (!plugin) return false;
          plugin.keyHandler(event.key);
          return true;
        },
        handlePaste(_, event, slice) {
          const clipboard = event.clipboardData;
          if (!clipboard) return false;
          return shortcuts.some(p => p.pasteHandler?.(slice, { text: clipboard.getData("text/plain") }));
        },
        handleDOMEvents: {
          compositionstart() { onComposition(true); return false; },
          compositionend() { onComposition(false); return false; },
        },
      });
      const mounted = view;
      return {
        element: mounted.dom,
        dispose() {
          mounted.destroy();
          if (view === mounted) { view = undefined; notify = undefined; }
        },
      };
    },
  };
  return session;
}

const css = values => Object.fromEntries(Object.entries(values || {}).flatMap(([key, value]) => {
  const property = key.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
  if (value === undefined) return [];
  if (key === "paddingHorizontal") return [["padding-inline", value + "px"]];
  if (key === "paddingVertical") return [["padding-block", value + "px"]];
  return [[property, typeof value === "number" && !["flex", "opacity", "flex-grow", "flex-shrink", "font-weight"].includes(property) ? value + "px" : value]];
}));

export function RichEditor(p) {
  let host;
  const [empty, setEmpty] = createSignal(true);
  const paragraphStyle = () => css(p.styles?.nodes?.paragraph);
  createEffect(() => {
    const editor = p.editor;
    if (!host || !editor) return;
    const size = () => p.onContentSizeChange?.({ contentSize: { height: host.firstElementChild?.scrollHeight || 22 } });
    const mounted = editor.mount(host, {
      role: "textbox", "aria-multiline": "true", "aria-label": p.accessibilityLabel || "",
      "data-id": p.testID || "", "data-layer": "RichEditor", "data-source": p.source || "",
      spellcheck: "false",
    }, (next, previous) => {
      setEmpty(next.doc.textContent.length === 0 && next.doc.childCount === 1 && next.doc.firstChild.childCount === 0);
      if (!next.doc.eq(previous.doc)) p.onChange?.();
      if (!next.selection.eq(previous.selection)) p.onSelectionChange?.({ selection: {
        empty: next.selection.empty, head: next.selection.head,
      } });
      queueMicrotask(size);
    }, composing => p.onCompositionChange?.({ composing }));
    setEmpty(!editor.doc.content?.some(block => block.content?.length));
    const observer = new ResizeObserver(size);
    observer.observe(mounted.element);
    p.ref?.({ focus: () => editor.focus(), blur: () => editor.blur() });
    if (p.autoFocus) queueMicrotask(() => editor.focus());
    onCleanup(() => { observer.disconnect(); mounted.dispose(); });
  });
  return <div style={{ position: "relative", overflow: "auto", ...css(p.style) }}>
    <div ref={host} class="preview-rich-editor" style={{ ...css(p.styles?.content), ...paragraphStyle() }} />
    {empty() && <span aria-hidden="true" style={{ position: "absolute", top: "5px", left: "4px", opacity: ".5",
      "pointer-events": "none", ...paragraphStyle() }}>{p.placeholder}</span>}
  </div>;
}
