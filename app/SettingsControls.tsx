import { Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { c } from "./palette";

export function SettingButton(p: { label: string; onPress: () => void; selected?: boolean; disabled?: boolean; text?: string; id?: string }) {
  return <Button testID={p.id} accessibilityLabel={p.label} disabled={p.disabled} onPress={p.onPress}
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
