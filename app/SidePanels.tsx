import { computed, effect, PanResponder, reduceMotion, signal, View } from "nsh";
import { c } from "./palette";

export function createSidePanels(width: () => number, isOpen: () => boolean, rosterOpen: () => boolean, closePanel: () => void) {
  // Keep preferred widths separate from temporary constraints while resizing the window.
  const collapsed = signal(false), rosterWidth = signal(248), profileWidth = signal(372);
  const rail = 72, minRoster = 216, minProfile = 240, minChat = 400;
  const layout = computed(() => {
    const w = width(), profileOpen = isOpen();
    const available = w - minChat;
    const room = available - (profileOpen ? minProfile : 0);
    const showRoster = profileOpen ? room >= rail : w >= 640 || rosterOpen();
    const small = collapsed() || (profileOpen && room < minRoster);
    const left = !showRoster ? 0 : small ? rail : Math.min(rosterWidth(), Math.max(minRoster, room));
    const right = !profileOpen ? 0 : available < minProfile ? w : Math.min(profileWidth(), available - left);
    return { left, right, small, room, available, fullProfile: profileOpen && available < minProfile,
      resizeLeft: left > 0 && room >= minRoster, resizeRight: profileOpen && available >= minProfile };
  });
  const resizing = signal(false);
  // Interpolate both edges on the same frame so the chat keeps its minimum
  // width even when opening the profile also collapses the roster.
  let last = layout();
  let current = { left: last.left, right: last.right, profile: last.right, reveal: 1 };
  const edges = signal(current);
  function present(value: typeof current) {
    current = value;
    edges.set(value);
  }
  effect(() => {
    const next = layout(), immediate = resizing() || reduceMotion();
    const animate = last.available === next.available &&
      (last.small !== next.small || Boolean(last.right) !== Boolean(next.right));
    last = next;
    const from = current;
    const finish = () => present({ left: next.left, right: next.right, profile: next.right, reveal: 1 });
    if (!animate || immediate || (from.left === next.left && from.right === next.right)) return finish();

    const start = performance.now(), duration = from.right === next.right ? 200 : 280;
    const profile = next.right || from.profile;
    let frame: number;
    function step() {
      const t = Math.min(1, (performance.now() - start) / duration);
      if (t >= 1) return finish();
      const remaining = (1 - t) ** 3;
      present({
        left: Math.round(next.left + (from.left - next.left) * remaining),
        right: Math.round(next.right + (from.right - next.right) * remaining),
        profile, reveal: next.left === from.left ? 1 : 1 - remaining,
      });
      frame = requestAnimationFrame(step);
    }
    step();
    return () => cancelAnimationFrame(frame);
  });
  const compact = () => layout().small;
  function toggleRosterSize() {
    const expand = compact();
    if (expand && layout().room < minRoster && isOpen()) closePanel();
    collapsed.set(!expand);
  }
  function Divider(p: { side: "left" | "right" }) {
    const left = p.side === "left", hover = signal(false), dragging = signal(false);
    let start = 0, preferred = 0;
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        start = layout()[p.side];
        preferred = left ? rosterWidth() : profileWidth();
        resizing.set(true); dragging.set(true);
      },
      onPanResponderMove: (_, g) => {
        const { available, room, left: roster, right: profile } = layout();
        if (left) {
          if (room < minRoster) return;
          const next = Math.round(start + g.dx);
          if (next < 180) { collapsed.set(true); rosterWidth.set(preferred); return; }
          if (compact() && next < 200) return;
          rosterWidth.set(Math.max(minRoster, Math.min(400, available - profile, next)));
          collapsed.set(false);
        } else {
          profileWidth.set(Math.max(minProfile, Math.min(560, available - roster, Math.round(start - g.dx))));
        }
      },
      onPanResponderRelease: (_, g) => {
        resizing.set(false); dragging.set(false);
        if (!left && start - g.dx < 236) { closePanel(); profileWidth.set(preferred); }
      },
      onPanResponderTerminate: () => { resizing.set(false); dragging.set(false); },
    });
    return <View testID={p.side + "-divider"} {...pan.panHandlers}
      onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)}
      style={{ position: "absolute", top: 0, bottom: 0, width: 8, ...(left ? { left: edges().left - 1 } : { right: edges().right - 4 }),
        cursor: "col-resize", alignItems: "center" }}>
      <View style={{ width: 2, alignSelf: left ? "flex-start" : "center", flex: 1, pointerEvents: "none", backgroundColor: dragging() || hover() ? c.accent + "4d" : "transparent" }} />
    </View>;
  }
  return { layout, edges, compact, toggleRosterSize, Divider };
}
