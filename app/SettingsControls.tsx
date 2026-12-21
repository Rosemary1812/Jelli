import { Text, View } from "nsh";
import { Button, Input, Switch } from "nsh/base";
import { ActionTip, keys } from "./Shortcuts";
import { c, dark } from "./palette";

export const selectionShadow = () => dark()
  ? "0 1px 4px #00000033, 0 0 0 1px #ffffff12"
  : "0 1px 4px #00000011, 0 0 0 1px #00000008";

export function SettingSegment(p: { label: string; onPress: () => void; selected: boolean; disabled: boolean; text?: string; id?: string }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.onPress}
    style={{ minWidth: 54, minHeight: 29, alignItems: "center", justifyContent: "center", borderRadius: 9,
      paddingHorizontal: 12, paddingVertical: 5, backgroundColor: p.selected ? c.lift : "transparent",
      boxShadow: p.selected ? selectionShadow() : "none", opacity: p.disabled ? 0.55 : 1 }}
    focusVisibleStyle={{ borderColor: c.accent, borderWidth: 1 }}>
    <Text style={{ fontSize: 13, fontWeight: p.selected ? "500" : "400", color: p.selected ? c.text : c.muted }}>{p.text ?? p.label}</Text>
  </Button>;
}

export function SettingButton(p: { label: string; onPress: () => void; selected?: boolean; disabled?: boolean; text?: string; id?: string; closesPanel?: boolean }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.onPress}
    tooltip={p.closesPanel ? <ActionTip label={p.label} shortcut={keys.close} onEscape={p.onPress} /> : undefined}
    style={{ borderRadius: 7, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: p.selected ? c.bubble : "transparent", opacity: p.disabled ? 0.55 : 1 }}
    hoverStyle={{ backgroundColor: c.bubble }} focusVisibleStyle={{ borderColor: c.accent, borderWidth: 1 }}>
    <Text style={{ fontSize: 13, fontWeight: p.selected ? "600" : "400", color: p.selected ? c.text : c.accent }}>{p.text ?? p.label}</Text>
  </Button>;
}

export function SettingField(p: { label: string; value: string; change: (value: string) => void; placeholder?: string }) {
  return <View style={{ gap: 4 }}>
    <Text style={{ fontSize: 12, color: c.muted }}>{p.label}</Text>
    <Input accessibilityLabel={p.label} value={p.value} onChange={e => p.change(e.value)} placeholder={p.placeholder}
      style={{ height: 34, color: c.text, backgroundColor: c.bubble, paddingHorizontal: 10, borderRadius: 7, fontSize: 13 }} />
  </View>;
}

export function Note(p: { text: string; error?: boolean }) {
  return <View selectable><Text style={{ fontSize: 13, lineHeight: 19, color: p.error ? "#bc5749" : c.muted }}>{p.text}</Text></View>;
}

export function SettingSwitch(p: { id: string; label: string; checked: boolean; disabled: boolean; change: (checked: boolean) => void }) {
  return <Switch testID={p.id} accessibilityLabel={p.label}
    checked={p.checked} disabled={p.disabled} onChange={e => p.change(e.checked)}
    hitSlop={5} style={{ padding: 2, borderRadius: 12 }} focusVisibleStyle={{ borderWidth: 1, borderColor: c.accent }}
    trackStyle={{ width: 32, height: 20, borderRadius: 10, backgroundColor: p.checked ? "#187ff8" : dark() ? "#63666d" : "#dedede" }}
    thumbStyle={{ position: "absolute", top: 2, left: p.checked ? 14 : 2, width: 16, height: 16, borderRadius: 8, backgroundColor: "#ffffff", boxShadow: "0 0.5px 1.6px rgba(0,0,0,0.12)" }} />;
}
