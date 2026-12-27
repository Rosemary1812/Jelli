import { platform, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import { t } from "./i18n";
import { c, dark, row } from "./palette";

export const bindings = { create: "mod+n", search: "mod+k", close: "escape", up: "up", down: "down" } as const;
const command = (binding: string) => [platform.os === "windows" ? "Ctrl" : "⌘", binding.split("+")[1].toUpperCase()];
export const keys = {
  create: command(bindings.create), search: command(bindings.search),
  send: ["↩"], newline: ["⇧", "↩"], close: ["Esc"], up: ["↑"], down: ["↓"],
} as const;

export function Keycaps(p: { keys: readonly string[] }) {
  return <View style={{ ...row, gap: 2 }}>
    <Each of={p.keys}>{key => <View style={{ minWidth: 16, height: 16, paddingHorizontal: 3, alignItems: "center",
      justifyContent: "center", borderRadius: 4, borderWidth: 0.5, borderColor: dark() ? "#555555" : "#dfdfdf",
      backgroundColor: dark() ? "#404040" : "#ededed" }}>
      <Text style={{ fontSize: 11, color: dark() ? "#eeeeee" : "#606060" }}>{key()}</Text>
    </View>}</Each>
  </View>;
}

export function ActionTip(p: { label: string; shortcut?: readonly string[]; placement?: "top" | "bottom" | "left" | "right"; showNewline?: boolean; onEscape?: () => void }) {
  // NSH consumes Escape while a tooltip is visible. Forward it to the active panel.
  return <Tooltip onOpenChange={e => { if (!e.open && e.reason === "cancel") p.onEscape?.(); }}
    placement={p.placement ?? "top"} style={{ paddingHorizontal: 10, paddingVertical: 7, gap: 6,
    borderWidth: 0.5, borderColor: c.line, borderRadius: 8, backgroundColor: c.card, boxShadow: "0 2px 9px rgba(0,0,0,0.11)" }}>
    <View style={{ ...row, gap: 9, justifyContent: "space-between" }}>
      <Text style={{ fontSize: 13, color: c.text }}>{p.label}</Text>
      <If when={p.shortcut}>{shortcut => <Keycaps keys={shortcut()} />}</If>
    </View>
    <If when={p.showNewline}><View style={{ ...row, gap: 9, justifyContent: "space-between" }}>
      <Text style={{ fontSize: 13, color: c.text }}>{t("换行", "New line")}</Text>
      <Keycaps keys={keys.newline} />
    </View></If>
  </Tooltip>;
}
