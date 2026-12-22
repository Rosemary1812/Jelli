import { t } from "./i18n";
import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { AgentMark } from "./AgentMark";
import { c, dark, row } from "./palette";

export function EngineOption(p: { id: string; label: string; brand?: string; selected: boolean; disabled?: boolean; current?: boolean; press: () => void }) {
  return <Button testID={p.id} accessibilityLabel={p.label} selected={p.selected} disabled={p.disabled} onPress={p.press}
    hoverStyle={{ opacity: 0.75 }} focusVisibleStyle={{ borderBottomWidth: 1, borderColor: c.accent }}
    style={{ ...row, height: 41, gap: 6 }}>
    <If when={p.brand}>{brand => <AgentMark engine={brand()} size={16} />}</If>
    <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: 13, fontWeight: p.selected ? "700" : "400",
      color: p.selected ? (dark() ? c.text : "#27262b") : dark() ? "#b5b5be" : "#71737b" }}>{p.label}</Text>
    <If when={p.current}><Text style={{ fontSize: 11, color: c.muted }}>{t("当前", "Current")}</Text></If>
  </Button>;
}

// Authentication belongs to Pi, independent of the right-hand model list.
export function PiAuth(p: { prefix: "engine" | "create"; api: boolean; disabled: boolean; change: (api: boolean) => void }) {
  function option(api: boolean, label: string) {
    const selected = () => api === p.api;
    return <Button testID={p.prefix + (api ? "-pi-api" : "-pi-local")} accessibilityLabel={label}
      selected={selected()} disabled={p.disabled} onPress={() => p.change(api)}
      style={{ ...row, gap: 5, height: 28 }} hoverStyle={{ opacity: 0.75 }}>
      <Text style={{ width: 13, fontSize: 12, color: c.text }}>{selected() ? "✓" : ""}</Text>
      <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: 12, color: selected() ? c.text : c.muted }}>{label}</Text>
    </Button>;
  }
  return <View style={{ paddingLeft: 8 }}>
    {option(false, t("本机配置", "Local config"))}
    {option(true, "OpenAI API")}
  </View>;
}
