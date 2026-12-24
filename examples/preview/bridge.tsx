import { render } from "solid-js/web";
import {
  createSignal,
  createMemo,
  createEffect,
  onCleanup,
  Show,
  Index,
  onMount,
} from "solid-js";
export { batch } from "solid-js";
// Preset actions and fixture content use Chinese, regardless of the host locale.
export const localeSettings = () => ({ languages: ["zh-CN"] });
export const computed = createMemo,
  cleanup = onCleanup,
  Path2D = window.Path2D;
export const [colorScheme, setColorScheme] = createSignal("light");
export const lifecycle = () => "active";
export const reduceMotion = () => true,
  currentWindow = () => ({
    set() {},
    on() {},
    focus() {},
    state: () => ({ visible: true }),
  });
export function signal(value) {
  const [read, set] = createSignal(value);
  return Object.assign(read, { set, update: set });
}
export function linkedSignal(fn) {
  const current = createMemo(() => signal(fn()));
  return Object.assign(() => current()(), {
    set: (value) => current().set(value),
    update: (change) => current().update(change),
  });
}
export function If(p) {
  return (
    <Show when={p.when} fallback={p.else}>
      {p.children}
    </Show>
  );
}
export function Each(p) {
  return <Index each={p.of}>{(item, index) => p.children(item, () => index)}</Index>;
}
function style(s = {}, flex = true) {
  const out = flex
    ? { display: "flex", "flex-direction": "column", "flex-shrink": 0 }
    : {};
  if (flex) out.position = "relative";
  if (Object.keys(s).some((k) => /^border.*Width$/.test(k))) {
    out["border-style"] = "solid";
    out["border-width"] = "0";
  }
  if (s.numberOfLines === 1)
    Object.assign(out, {
      overflow: "hidden",
      "text-overflow": "ellipsis",
      "white-space": "nowrap",
    });
  for (let [key, v] of Object.entries(s)) {
    if (v === undefined) continue;
    if (key === "transform") {
      const x = v[0]?.translateX;
      if (typeof x === "function") out.transform = `translateX(${x()}px)`;
      continue;
    }
    if (v === "box-none") { out["pointer-events"] = "none"; continue; }
    if (key === "marginHorizontal") key = "marginInline";
    if (key === "marginVertical") key = "marginBlock";
    if (key === "paddingHorizontal") key = "paddingInline";
    if (key === "paddingVertical") key = "paddingBlock";
    out[key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())] =
      typeof v === "number" &&
      ![
        "opacity",
        "flex",
        "flexShrink",
        "flexGrow",
        "zIndex",
        "fontWeight",
      ].includes(key)
        ? v + "px"
        : v;
  }
  return out;
}
// Chromium can send contextmenu before pointerup. Use manual dismissal
// so releasing the right button doesn't immediately close the popover.
export const Menu = {
  popup(items, at = { x: 0, y: 0 }) {
    return new Promise((resolve) => {
      const menu = document.createElement("div");
      menu.popover = "manual";
      const listeners = new AbortController();
      const options = { capture: true, signal: listeners.signal };
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (!menu.contains(event.target)) menu.hidePopover();
        },
        options,
      );
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            menu.hidePopover();
          }
        },
        options,
      );
      window.addEventListener("blur", () => menu.hidePopover(), {
        signal: listeners.signal,
      });
      menu.setAttribute("role", "menu");
      menu.style.cssText =
        "inset:auto;margin:0;padding:4px;background:Canvas;color:CanvasText;border:1px solid #8885;border-radius:9px;box-shadow:0 5px 20px #0002";
      menu.style.colorScheme = colorScheme();
      for (const item of items.filter(Boolean)) {
        const button = document.createElement("button");
        button.setAttribute("role", "menuitem");
        button.textContent = item.label;
        button.disabled = item.disabled;
        button.style.cssText =
          "display:block;width:100%;padding:6px 14px;color:inherit;border-radius:5px";
        button.onmouseenter = () => {
          button.style.background = "#8883";
        };
        button.onmouseleave = () => {
          button.style.background = "";
        };
        button.onclick = () => {
          menu.hidePopover();
          item.onSelect?.();
        };
        menu.append(button);
      }
      menu.ontoggle = (e) => {
        if (e.newState === "closed") {
          listeners.abort();
          menu.remove();
          resolve();
        }
      };
      document.body.append(menu);
      menu.showPopover();
      menu.style.left =
        Math.max(0, Math.min(at.x, innerWidth - menu.offsetWidth)) + "px";
      menu.style.top =
        Math.max(0, Math.min(at.y, innerHeight - menu.offsetHeight)) + "px";
    });
  },
};
// The preview shows the roster buttons at the preset panel width.
// Native agent menus and divider drags are only available in the desktop app.
export const ContextMenu = (p) => p.trigger;
export const MenuItem = () => null, MenuSeparator = MenuItem, Submenu = MenuItem;
export const PanResponder = { create: () => ({ panHandlers: {} }) };

function contextMenu(p, event) {
  if (!p.onContextMenu || p.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  p.onContextMenu({ pagePosition: { x: event.clientX, y: event.clientY } });
}
function mouseHandler(handler) {
  if (!handler) return;
  return (event) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    handler({ position: { x: event.clientX - left, y: event.clientY - top } });
  };
}
function viewRef(el) {
  return {
    focus: () => el.focus(),
    blur: () => el.blur(),
    async measure() {
      const { x, y, width, height } = el.getBoundingClientRect();
      return {
        pagePosition: { x, y },
        bounds: { origin: { x: el.offsetLeft, y: el.offsetTop }, size: { width, height } },
      };
    },
  };
}
export function View(p) {
  return (
    <div
      ref={(v) => {
        p.ref?.(viewRef(v));
        if (p.onLayout) {
          const observer = new ResizeObserver(() => p.onLayout({
            bounds: { origin: { x: v.offsetLeft, y: v.offsetTop }, size: { width: v.clientWidth, height: v.clientHeight } },
          }));
          observer.observe(v);
          onCleanup(() => observer.disconnect());
        }
      }}
      onPointerDown={p.onTouchStartCapture}
      onPointerMove={p.onTouchMoveCapture}
      onPointerUp={p.onTouchEndCapture}
      onPointerCancel={p.onTouchCancelCapture}
      onContextMenu={(e) => contextMenu(p, e)}
      onMouseEnter={mouseHandler(p.onMouseEnter)}
      onMouseMove={mouseHandler(p.onMouseMove)}
      onMouseLeave={p.onMouseLeave}
      aria-label={p.accessibilityLabel}
      data-box-none={p.style?.pointerEvents === "box-none" ? "" : undefined}
      data-layer={p.role === "image" ? "Avatar" : "View"}
      data-id={p.testID}
      data-source={p.source}
      style={style(p.style)}
    >
      {p.children}
    </div>
  );
}
export function Scroll(p) {
  return (
    <div
      data-id={p.testID}
      ref={(el) => {
        p.ref?.({
          scrollToEnd: () => (el.scrollTop = el.scrollHeight),
          scrollToIndex: ({ index }) =>
            el.firstElementChild.children[index]?.scrollIntoView({
              block: "nearest",
            }),
        });
        if (p.initialScrollAtEnd)
          onMount(() => (el.scrollTop = el.scrollHeight));
      }}
      data-layer={p.each ? "List" : "Scroll"}
      data-source={p.source}
      style={{ ...style(p.style), "overflow-y": "auto", "min-height": 0 }}
    >
      <div style={style(p.contentStyle)}>{p.children}</div>
    </div>
  );
}
export function Text(p) {
  return (
    <span
      data-layer="Text"
      data-source={p.source}
      style={{
        "white-space": "pre-line",
        "line-height": "1.23",
        ...style(p.style, false),
      }}
    >
      {p.children}
    </span>
  );
}
export function Button(p) {
  const [hover, set] = createSignal(false);
  const [active, setActive] = createSignal(false);
  return (
    <button
      data-layer="Action"
      data-source={p.source}
      data-id={p.testID}
      aria-label={p.accessibilityLabel}
      disabled={p.disabled}
      ref={(el) => p.ref?.(viewRef(el))}
      onContextMenu={(e) => contextMenu(p, e)}
      onClick={() => p.onPress?.()}
      onPointerDown={() => setActive(true)}
      onPointerUp={() => setActive(false)}
      onPointerCancel={() => setActive(false)}
      onMouseEnter={(e) => { set(true); mouseHandler(p.onMouseEnter)?.(e); }}
      onMouseMove={mouseHandler(p.onMouseMove)}
      onMouseLeave={(e) => { set(false); setActive(false); mouseHandler(p.onMouseLeave)?.(e); }}
      style={style({
        ...p.style,
        ...(hover() && !p.disabled ? p.hoverStyle : {}),
        ...(active() && !p.disabled ? p.activeStyle : {}),
      })}
    >
      {p.children}
    </button>
  );
}
export function Input(p) {
  let input;
  onMount(() => {
    if (p.autoFocus) input?.focus();
  });
  const props = {
    ref: (el) => {
      input = el;
      p.ref?.(el);
    },
    "data-layer": "Input",
    "data-source": p.source,
    "data-id": p.testID,
    get "aria-label"() {
      return p.accessibilityLabel;
    },
    get value() {
      return p.value;
    },
    get placeholder() {
      return p.placeholder;
    },
    get style() {
      return style(p.style, false);
    },
    onCompositionStart: () => p.onCompositionChange?.({ composing: true }),
    onCompositionEnd: () => p.onCompositionChange?.({ composing: false }),
    onKeyDown: (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && p.onSubmit) {
        e.preventDefault();
        p.onSubmit();
      }
    },
    onInput: (e) => {
      const el = e.currentTarget;
      p.onChange({ value: el.value });
      if (p.onContentSizeChange) {
        el.style.height = "auto";
        const height = el.scrollHeight;
        el.style.height = "";
        p.onContentSizeChange({ size: { height: height - 10 } });
        el.style.height = style(p.style, false).height;
      }
    },
  };
  return p.multiline ? <textarea {...props} /> : <input {...props} />;
}
export function Canvas(p) {
  return (
    <canvas
      data-layer="Canvas"
      data-source={p.source}
      ref={(el) => createEffect(() => {
        const ctx = el.getContext("2d");
        ctx.reset();
        ctx.scale(2, 2);
        p.draw(ctx, p.style);
      })}
      width={p.style.width * 2}
      height={p.style.height * 2}
      style={style(p.style, false)}
    />
  );
}

export const Application = {
  on(event, listener) {
    if (event !== "quit") return () => {};
    window.addEventListener("pagehide", listener);
    return () => window.removeEventListener("pagehide", listener);
  },
};
// The preview uses browser scrolling and hides the native scrollbar.
export const Scrollbar = { setTheme() {} };
export const Tray = { set() {} },
  platform = { os: "browser" },
  Easing = { bezier: () => (t) => t, out: (fn) => (t) => 1 - fn(1 - t), cubic: (t) => t ** 3, linear: (t) => t },
  createAnimatedValue = (value) => {
    const current = signal(value);
    current.interpolate = ({ inputRange, outputRange }) => () => {
      const x = current();
      let i = 0;
      while (i < inputRange.length - 2 && x > inputRange[i + 1]) i++;
      const fraction = Math.max(0, Math.min(1, (x - inputRange[i]) / (inputRange[i + 1] - inputRange[i])));
      return outputRange[i] + (outputRange[i + 1] - outputRange[i]) * fraction;
    };
    current.timing = (target) => { current.set(target); return Promise.resolve({ finished: true }); };
    current.keyframes = (frames) => current.timing(frames.at(-1));
    return current;
  };
export const openUrl = async () => ({ opened: false });
export const nativeComponent = () => () => null,
  Video = () => null,
  AudioPlayer = Video,
  Tooltip = Video;
// build.mjs imports bundled SVGs as text. Never fetch fixture or local file paths.
export function Image(p) {
  const svg = () => p.src.replaceAll("currentColor", p.style?.tintColor ?? "black");
  return <Show when={typeof p.src === "string" && p.src.startsWith("<svg ")}>
    <img alt="" src={`data:image/svg+xml,${encodeURIComponent(svg())}`} style={style(p.style, false)} />
  </Show>;
}
export const Storage = {
  async getItem() {
    return null;
  },
  async setItem() {},
};
export function effect(fn) {
  createEffect(() => {
    const dispose = fn();
    if (typeof dispose === "function") onCleanup(dispose);
  });
}
export const keymap = {
  bind(key, fn) {
    const handle = (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      const code =
        (e.metaKey || e.ctrlKey ? "mod+" : "") +
        e.key.toLowerCase().replace(/^arrow/, "");
      if (code === key) {
        e.preventDefault();
        fn();
      }
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  },
};
export function mount(App) {
  const root = document.getElementById("app");
  render(() => <App />, root);
  const { action } = window.board;
  if (action) {
    const observer = new MutationObserver(() => {
      const button = root.querySelector(`button[aria-label="${action}"]`);
      if (button) {
        observer.disconnect();
        button.click();
      }
    });
    observer.observe(root, { childList: true, subtree: true });
  }
}
export function TextView(p) {
  return (
    <Text source={p.source} style={p.styles?.root}>
      {p.markdown}
    </Text>
  );
}
export function List(p) {
  return (
    <Scroll {...p}>
      <Index each={p.each}>{(item, i) => p.children(item, () => i)}</Index>
    </Scroll>
  );
}
export function Dialog(p) {
  const close = () => p.onOpenChange?.({ open: false });
  onMount(() => p.onOpen?.());
  onCleanup(() => p.onClose?.());
  if (p.closeOnEscape !== false) onCleanup(keymap.bind("escape", close));
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        "z-index": 10,
        ...style(p.backdropStyle, false),
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-label={p.accessibilityLabel}
        data-layer="Dialog"
        data-id={p.testID}
        data-source={p.source}
        style={style(p.style)}
      >
        {p.children}
      </div>
    </div>
  );
}
export function Popover(p) {
  let el;
  const dismiss = (e) => {
    if (p.open && !el.contains(e.target)) p.onOpenChange({ open: false });
  };
  document.addEventListener("pointerdown", dismiss);
  onCleanup(() => document.removeEventListener("pointerdown", dismiss));
  return (
    <div ref={el} style={{ position: "relative" }}>
      <div onClick={() => p.onOpenChange({ open: !p.open })}>{p.trigger}</div>
      <Show when={p.open}>
        <div
          style={{
            position: "absolute",
            bottom: "40px",
            right: 0,
            "z-index": 3,
          }}
        >
          {p.children}
        </div>
      </Show>
    </div>
  );
}
export function Slider(p) {
  return (
    <input
      type="range"
      data-source={p.source}
      data-id={p.testID}
      aria-label={p.accessibilityLabel}
      min={p.min}
      max={p.max}
      step={p.step}
      value={p.value}
      disabled={p.disabled}
      style={{
        ...style(p.trackStyle, false),
        margin: 0,
        "accent-color": "#777",
        ...(!p.thumbStyle?.backgroundColor && { opacity: 0, padding: 0, width: "100%" }),
      }}
      onInput={(e) => p.onChange?.({ value: e.currentTarget.valueAsNumber })}
      onChange={(e) =>
        p.onChangeEnd?.({ value: e.currentTarget.valueAsNumber })
      }
    />
  );
}
export function Switch(p) {
  return (
    <input
      type="checkbox"
      data-source={p.source}
      data-id={p.testID}
      aria-label={p.accessibilityLabel}
      checked={p.checked}
      disabled={p.disabled}
      onChange={(e) => p.onChange({ checked: e.target.checked })}
    />
  );
}
export function Select(p) {
  return (
    <select
      data-source={p.source}
      data-id={p.testID}
      aria-label={p.accessibilityLabel}
      disabled={p.disabled}
      style={style(p.style, false)}
      onChange={(e) => p.onChange({ value: e.target.value })}
    >
      <Index each={p.items}>
        {(item) => (
          <option
            selected={item().value === p.value}
            disabled={item().disabled}
            value={item().value}
          >
            {item().title}
          </option>
        )}
      </Index>
    </select>
  );
}

// Keep desktop child windows inside the same frame so their controls remain annotatable.
const windows = new Map();
export const Window = {
  get: (id) => windows.get(id),
  open(content, options) {
    const existing = windows.get(options.id);
    if (existing) return existing;
    const dialog = document.createElement("dialog");
    dialog.style.cssText =
      "padding:0;border:0;border-radius:14px;max-width:96vw;max-height:96vh";
    dialog.style.width = options.defaultSize.width + "px";
    dialog.style.height = options.defaultSize.height + "px";
    document.body.append(dialog);
    const dispose = render(
      () => (
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            height: "100%",
          }}
        >
          <button
            style={{ padding: "8px", background: "#eee", color: "#222" }}
            onClick={() => dialog.close()}
          >
            × 关闭 {options.title}
          </button>
          {content()}
        </div>
      ),
      dialog,
    );
    const handle = { close: () => dialog.close(), focus: () => dialog.focus() };
    windows.set(options.id, handle);
    dialog.addEventListener(
      "close",
      () => {
        windows.delete(options.id);
        dispose();
        dialog.remove();
      },
      { once: true },
    );
    dialog.showModal();
    return handle;
  },
};
