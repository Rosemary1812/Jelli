import { t } from "./i18n";
import { Text, View } from "nsh";
import { Select, Slider } from "nsh/base";
import { c, row } from "./palette";

const labels: Record<string, string> = {
  none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "极高", ultra: "超高",
};
function title(value: string) { return value ? t(labels[value] ?? value, value) : t("默认", "Default"); }

export function EffortSlider(p: { efforts: string[]; value: string; disabled: boolean; change: (value: string) => void }) {
  const stops = () => p.efforts.length === 1 ? ["", ...p.efforts] : p.efforts;
  const index = () => stops().indexOf(p.value);
  const max = () => Math.max(1, p.efforts.length - 1);
  const items = () => [{ value: "default", title: t("默认", "Default") }, ...p.efforts.map(value => ({ value, title: title(value) }))];
  function choose(i: number) {
    const value = stops()[i];
    if (!p.disabled && value !== undefined && value !== p.value) p.change(value);
  }

  return <View style={{ ...row, height: 48, gap: 12, opacity: p.disabled ? 0.5 : 1 }}>
    <Text style={{ fontSize: 12, width: 70, color: c.muted }}>{t("思考强度", "Effort")}</Text>
    <View style={{ flex: 1, minWidth: 0 }}>
      <View style={{ position: "absolute", left: 0, right: 0, top: 6, height: 20, borderRadius: 10, backgroundColor: c.well, pointerEvents: "none" }}>
        <View style={{ marginHorizontal: 9, height: 20 }}>
          <If when={index() >= 0}>
            <View style={{ width: `${100 * index() / max()}%`, height: 20 }}>
              <View style={{ position: "absolute", left: -9, right: -9, height: 20, borderRadius: 10, backgroundColor: c.muted }} />
            </View>
          </If>
          <View style={{ ...row, gap: 0, position: "absolute", left: -1, right: -1, top: 9, justifyContent: "space-between" }}>
            <Each of={stops()} key={v => v}>{v =>
              <View style={{ width: 2, height: 2, borderRadius: 1, opacity: 0.55, backgroundColor: stops().indexOf(v()) <= index() ? c.onAccent : c.muted }} />
            }</Each>
          </View>
        </View>
      </View>
      <Slider testID="engine-effort-slider" accessibilityLabel={t(`思考强度，${title(p.value)}`, `Reasoning effort, ${title(p.value)}`)}
        value={Math.max(0, index())} min={0} max={max()} step={1} disabled={p.disabled}
        onChange={e => choose(e.value as number)} onChangeEnd={e => choose(e.value as number)}
        trackStyle={{ height: 32, paddingHorizontal: 9, justifyContent: "center", cursor: "pointer" }}
        indicatorStyle={{ height: 20 }}
        thumbClass="focus-visible:outline-2"
        thumbStyle={{ width: 18, height: 18, borderRadius: 9, backgroundColor: c.onAccent,
          pointerEvents: index() < 0 ? "none" : "auto", opacity: index() < 0 ? 0 : 1,
          boxShadow: "0 1px 4px rgba(0,0,0,0.14)" }} />
    </View>
    <View style={{ width: 70, alignItems: "flex-end" }}>
      <Select testID="engine-effort" accessibilityLabel={t("思考强度", "Effort")} items={items()} value={p.value || "default"} disabled={p.disabled}
        onChange={e => { if (e.value !== null) p.change(e.value === "default" ? "" : e.value); }}
        popupStyle={{ width: 110, padding: 4, backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 9 }}
        itemStyle={{ paddingHorizontal: 12, paddingVertical: 7, color: c.text, fontSize: 13 }}
        trigger={<View style={{ ...row, height: 32, width: 70, justifyContent: "flex-end" }}>
          <Text style={{ fontSize: 13, fontWeight: "500", color: c.text, numberOfLines: 1 }}>{title(p.value)}</Text>
          <Text style={{ color: c.text }}>⌄</Text>
        </View>} />
    </View>
  </View>;
}
