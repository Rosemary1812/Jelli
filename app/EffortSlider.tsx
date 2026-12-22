import { t } from "./i18n";
import { createAnimatedValue, Easing, effect, reduceMotion, signal, Text, View, type ViewRef } from "nsh";
import { Slider } from "nsh/base";
import { c, row } from "./palette";

const labels: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "极高", ultra: "超高",
};
function title(value: string) { return value ? t(labels[value] ?? value, value) : t("默认", "Default"); }

export function EffortSlider(p: { efforts: string[]; value: string; disabled: boolean; change: (value: string) => void }) {
  const stops = () => ["", ...p.efforts];
  const index = () => stops().indexOf(p.value);
  const max = () => Math.max(1, p.efforts.length);
  function choose(i: number) {
    const value = stops()[i];
    if (!p.disabled && value !== undefined && value !== p.value) p.change(value);
  }

  // Keep the native integer slider for keys, assistive actions and value changes.
  // The fill and thumb share one continuous offset, even between stops.
  const offset = createAnimatedValue(0);
  const width = signal(0);
  const dragging = signal(false);
  let track!: ViewRef;
  let origin: number | undefined;
  let gesture = 0;
  let previousWidth = 0;
  const position = () => width() * Math.max(0, index()) / max();
  effect(() => {
    if (dragging()) return;
    const target = position();
    if (width() !== previousWidth || reduceMotion()) offset.set(target);
    else offset.timing(target, { duration: 135, easing: Easing.out(Easing.cubic) });
    previousWidth = width();
  });

  async function start(pageX: number) {
    if (p.disabled) return;
    const id = ++gesture;
    const center = position();
    const frame = await track.measure();
    if (id !== gesture || !frame) return;
    const left = frame.pagePosition.x + 9;
    origin = Math.abs(pageX - left - center) <= 9 ? pageX - center : left;
  }
  function end() {
    gesture++;
    origin = undefined;
    dragging.set(false);
  }

  return <View style={{ ...row, height: 48, gap: 12, opacity: p.disabled ? 0.5 : 1 }}>
    <Text style={{ fontSize: 12, width: 70, color: c.muted }}>{t("思考强度", "Effort")}</Text>
    <View style={{ flex: 1, minWidth: 0 }} ref={v => { track = v; }}
      onLayout={e => width.set(Math.max(0, e.bounds.size.width - 18))}
      onTouchStartCapture={e => start(e.pageX)}
      onTouchMoveCapture={e => {
        if (origin === undefined || p.disabled) return;
        dragging.set(true);
        offset.set(Math.max(0, Math.min(width(), e.pageX - origin)));
      }}
      onTouchEndCapture={end} onTouchCancelCapture={end}>
      <View style={{ position: "absolute", left: 0, right: 0, top: 6, height: 20, pointerEvents: "none" }}>
        <View style={{ height: 20, borderRadius: 10, overflow: "hidden", backgroundColor: c.well }}>
          <View style={{ position: "absolute", left: 2, right: 2, top: 2, height: 16, borderRadius: 8, overflow: "hidden" }}>
            <View style={{ position: "absolute", right: "100%", marginRight: -7, width: "100%", height: 16,
              backgroundColor: c.muted, transform: [{ translateX: offset }] }} />
          </View>
          <View style={{ ...row, gap: 0, position: "absolute", left: 8, right: 8, top: 9, justifyContent: "space-between" }}>
            <Each of={stops()} key={v => v}>{v =>
              <View style={{ width: 2, height: 2, borderRadius: 1, opacity: 0.55, backgroundColor: stops().indexOf(v()) <= index() ? c.onAccent : c.muted }} />
            }</Each>
          </View>
        </View>
        <View style={{ position: "absolute", left: 0, top: 1, width: 18, height: 18, borderRadius: 9, backgroundColor: c.onAccent,
          transform: [{ translateX: offset }], boxShadow: "0 1px 4px rgba(0,0,0,0.10)" }} />
      </View>
      <Slider testID="engine-effort-slider" accessibilityLabel={t(`思考强度，${title(p.value)}`, `Reasoning effort, ${title(p.value)}`)}
        value={Math.max(0, index())} min={0} max={max()} step={1} disabled={p.disabled}
        onChange={e => choose(e.value as number)} onChangeEnd={e => choose(e.value as number)}
        trackStyle={{ height: 32, paddingHorizontal: 9, justifyContent: "center", cursor: "pointer" }}
        indicatorStyle={{ height: 20 }}
        thumbClass="focus-visible:outline-2"
        thumbStyle={{ width: 18, height: 18, borderRadius: 9 }} />
    </View>
    <View testID="engine-effort" style={{ width: 70, alignItems: "flex-end" }}>
      <Text style={{ fontSize: 13, fontWeight: "500", color: c.text, numberOfLines: 1 }}>{title(p.value)}</Text>
    </View>
  </View>;
}
