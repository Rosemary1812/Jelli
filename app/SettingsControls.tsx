import { Canvas, Path2D, reduceMotion, signal, Text, View } from "nsh";
import { t } from "./i18n";
import { Button, Input, Select, Switch } from "nsh/base";
import { ActionTip, keys } from "./Shortcuts";
import { c, dark, row } from "./palette";

const chevron = new Path2D("M3 6L7 10L11 6");

export function SettingChoice(p: {
  id: string; label: string; value: string; disabled: boolean; first?: boolean;
  items: { value: string; title: string }[]; change: (value: string) => void;
}) {
  const open = signal(false);
  return <View style={{ ...row, minHeight: 56, paddingVertical: 10, paddingHorizontal: 16,
    borderTopWidth: p.first ? 0 : 1, borderColor: c.line }}>
    <Text style={{ flex: 1, fontSize: 14, fontWeight: "500", color: c.text }}>{p.label}</Text>
    <Select testID={p.id} accessibilityLabel={p.label} items={p.items} value={p.value} disabled={p.disabled}
      onOpenChange={e => open.set(e.open)}
      onChange={e => { if (e.value !== null && e.value !== p.value) p.change(e.value); }}
      cover={false} offset={4}
      popupStyle={{ width: 158, padding: 4, backgroundColor: c.card, borderColor: dark() ? "#494949" : "#e6e6e6",
        borderWidth: 1, borderRadius: 9, boxShadow: "0 7px 20px rgba(0,0,0,0.12)",
        transitionProperty: "opacity, transform", transitionDuration: reduceMotion() ? 0 : 130,
        transitionTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)" }}
      popupStartingStyle={reduceMotion() ? {} : { opacity: 0, transform: "translateY(-3px) scale(0.98)" }}
      itemStyle={{ paddingHorizontal: 10, paddingVertical: 7, color: c.text, fontSize: 13 }}
      trigger={<View style={{ ...row, width: 148, height: 32, paddingLeft: 10, paddingRight: 9, borderRadius: 7,
        borderWidth: 1, borderColor: open() ? dark() ? "#777777" : "#aaaab0" : dark() ? "#505050" : "#dedee2",
        backgroundColor: open() ? c.bubble : c.card, opacity: p.disabled ? 0.55 : 1 }}>
        <Text style={{ flex: 1, fontSize: 13, color: c.text }}>{p.items.find(item => item.value === p.value)?.title ?? t("未读取", "Not loaded")}</Text>
        <View testID={`${p.id}-chevron`} style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center",
          transform: open() ? "rotate(180deg)" : "rotate(0deg)", transitionProperty: "transform",
          transitionDuration: reduceMotion() ? 0 : 130 }}>
          <Canvas style={{ width: 14, height: 14 }} draw={ctx => {
            ctx.strokeStyle = c.muted; ctx.lineWidth = 1.35; ctx.lineCap = "round"; ctx.lineJoin = "round";
            ctx.stroke(chevron);
          }} />
        </View>
      </View>} />
  </View>;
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
