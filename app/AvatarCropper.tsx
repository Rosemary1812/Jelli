import { Image, PanResponder, signal, Text, View } from "nsh";
import { Button, Slider } from "nsh/base";
import { cropAt, type Crop } from "./avatar-crop";
import { t } from "./i18n";
import { c, row } from "./palette";

export function AvatarCropper(p: {
  path: string; diameter: number; busy: boolean; error: string;
  cancel: () => void; confirm: (crop: Crop) => void;
}) {
  const size = signal({ width: 0, height: 0 }), zoom = signal(1);
  const crop = signal<Crop>({ x: 0, y: 0, side: 1 }), failed = signal(false);
  const scale = () => p.diameter / crop().side;
  const ready = () => size().width > 0 && !failed() && !p.busy;
  function resize(value: number) {
    if (!ready()) return;
    zoom.set(value);
    crop.set(cropAt(size(), value, crop()));
  }
  let start = crop();
  const drag = PanResponder.create({
    onStartShouldSetPanResponder: ready,
    onPanResponderGrant: () => { start = crop(); },
    onPanResponderMove: (_, g) => crop.set(cropAt(size(), zoom(), start, g.dx / scale(), g.dy / scale())),
  });
  return <View testID="avatar-cropper" style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0,
    alignItems: "center", justifyContent: "center", backgroundColor: c.card, gap: 12 }}>
    <Text style={{ color: c.text, fontSize: 17, fontWeight: "600" }}>{t("拖动调整头像", "Drag to position your photo")}</Text>
    <View {...drag.panHandlers} testID="avatar-drag" style={{ width: p.diameter, height: p.diameter,
      borderRadius: p.diameter / 2, overflow: "hidden", backgroundColor: c.well, cursor: "grab" }}>
      <Image src={p.path} onLoad={e => {
        if (size().width) return;
        if (!e.size.width || !e.size.height) { failed.set(true); return; }
        size.set(e.size);
        crop.set(cropAt(e.size, 1));
      }} onError={() => failed.set(true)} style={{ position: "absolute", pointerEvents: "none",
        left: -crop().x * scale(), top: -crop().y * scale(),
        width: size().width ? size().width * scale() : p.diameter,
        height: size().height ? size().height * scale() : p.diameter }} />
    </View>
    <View style={{ ...row, width: p.diameter }}>
      <Text style={{ color: c.muted }}>−</Text>
      <View style={{ flex: 1 }}>
        <View style={{ position: "absolute", top: 12, left: 8, right: 8, height: 3, borderRadius: 2, backgroundColor: c.line }} />
        <Slider testID="avatar-zoom" accessibilityLabel={t("缩放头像", "Zoom photo")} min={1} max={4} step={0.01} value={zoom()}
          disabled={!ready()} onChange={e => resize(e.value as number)} onChangeEnd={e => resize(e.value as number)}
          trackStyle={{ height: 26, justifyContent: "center", paddingHorizontal: 8, cursor: "pointer" }}
          indicatorStyle={{ height: 3, backgroundColor: c.accent, borderRadius: 2 }}
          thumbStyle={{ width: 16, height: 16, borderRadius: 8, backgroundColor: c.accent }} />
      </View>
      <Text style={{ color: c.muted }}>＋</Text>
    </View>
    <If when={failed() || p.error}><Text style={{ color: "#d45c54", fontSize: 13, numberOfLines: 2 }}>
      {failed() ? t("无法读取图片", "Cannot read image") : p.error}
    </Text></If>
    <View style={{ ...row, gap: 24 }}>
      <Button accessibilityLabel={t("取消裁剪", "Cancel crop")} disabled={p.busy} onPress={p.cancel} style={{ padding: 10 }}>
        <Text style={{ color: c.text }}>{t("取消", "Cancel")}</Text>
      </Button>
      <Button accessibilityLabel={t("使用照片", "Use photo")} disabled={!ready()} onPress={() => p.confirm(crop())}
        style={{ paddingHorizontal: 24, paddingVertical: 10, borderRadius: 20, backgroundColor: c.accent, opacity: ready() ? 1 : .45 }}>
        <Text style={{ color: c.onAccent, fontWeight: "500" }}>{t("使用照片", "Use photo")}</Text>
      </Button>
    </View>
  </View>;
}
