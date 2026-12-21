import { computed, PanResponder, signal, View } from "nsh";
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
        dragging.set(true);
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
        dragging.set(false);
        if (!left && start - g.dx < 236) { closePanel(); profileWidth.set(preferred); }
      },
      onPanResponderTerminate: () => dragging.set(false),
    });
    return <View testID={p.side + "-divider"} {...pan.panHandlers}
      onMouseEnter={() => hover.set(true)} onMouseLeave={() => hover.set(false)}
      style={{ position: "absolute", top: 0, bottom: 0, width: 8, ...(left ? { left: layout().left - 4 } : { right: layout().right - 4 }),
        cursor: "col-resize", alignItems: "center" }}>
      <View style={{ width: 2, flex: 1, pointerEvents: "none", backgroundColor: dragging() ? c.accent : hover() ? c.accent + "4d" : "transparent" }} />
    </View>;
  }
  return { layout, compact, toggleRosterSize, Divider };
}
