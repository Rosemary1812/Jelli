import { t } from "./i18n";
import { Text } from "nsh";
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
