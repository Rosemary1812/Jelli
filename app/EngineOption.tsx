import { t } from "./i18n";
import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { AgentMark } from "./AgentMark";
import { c, dark, row } from "./palette";

export function EngineOption(p: { id: string; label: string; detail?: string; brand?: string; selected: boolean; disabled?: boolean; current?: boolean; press: () => void }) {
  return <Button testID={p.id} accessibilityLabel={p.detail ? p.label + " · " + p.detail : p.label} selected={p.selected} disabled={p.disabled} onPress={p.press}
    hoverStyle={{ opacity: 0.75 }} focusVisibleStyle={{ borderBottomWidth: 1, borderColor: c.accent }}
    style={{ ...row, height: p.detail ? 48 : 41, gap: 6 }}>
    <If when={p.brand}>{brand => <AgentMark engine={brand()} size={16} />}</If>
    <View style={{ flexShrink: 1, gap: 2 }}>
      <Text style={{ numberOfLines: 1, fontSize: 13, fontWeight: p.selected ? "700" : "400",
        color: p.selected ? (dark() ? c.text : "#27262b") : dark() ? "#b5b5be" : "#71737b" }}>{p.label}</Text>
      <If when={p.detail}>{detail => <Text style={{ fontSize: 11, color: c.muted }}>{detail()}</Text>}</If>
    </View>
    <If when={p.current}><Text style={{ fontSize: 11, color: c.muted }}>{t("当前", "Current")}</Text></If>
  </Button>;
}
