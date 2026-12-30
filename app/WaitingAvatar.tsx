import { Canvas, computed, effect, Image, linkedSignal, reduceMotion, signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { avatarBodyPath, avatarEye, subscribeAvatarClock } from "./Avatar";
import { createAvatarMotion } from "./avatar-art";
import { marineEyes } from "./marine-face";
import { t } from "./i18n";
import { marinePaint } from "./marine-paint";
import { mascots, type Mascot } from "./sea-mascots";

// Coordinates share the mascot paths' view box. Bubbles start beside the moving silhouette.
const strokes = {
  octopus: { x: 87, y: 53, drift: 21, lift: 2, tilt: 2 },
  ray: { x: 110, y: 23, drift: 17, lift: 1, tilt: 3 },
  star: { x: 99, y: 35, drift: 19, lift: 2, tilt: 4 },
  moon: { x: 104, y: 48, drift: 17, lift: 3, tilt: 1 },
  bell: { x: 88, y: 63, drift: 15, lift: 5, tilt: 2 },
  ribbon: { x: 94, y: 71, drift: 25, lift: 2, tilt: 4 },
  photo: { x: 108, y: 68, drift: 15, lift: 0, tilt: 0 },
};
const pale: Record<string, string> = {
  [mascots.octopus.fill]: "#ffd1ad", [mascots.ray.fill]: "#afd9ff", [mascots.star.fill]: "#ffe392",
  [mascots.moon.fill]: "#c9ceff", [mascots.bell.fill]: "#a0e7de", [mascots.ribbon.fill]: "#ffbbbb",
};
const strokePeriod = 5600;
const bubblePeriod = 5040;
const keys = [0, .075, .24, .435, .64, .74];
const rise = [0, 5, 19, 34, 50, 58];
const size = [.4, .75, 1, 1, .88, .7];
const opacity = [0, .95, 1, 1, .7, 0];

export function WaitingAvatar(p: { mascot: Mascot; tint?: string; photo?: string; name?: string }) {
  const window = currentWindow();
  const motion = createAvatarMotion("thinking");
  const live = computed(() => !reduceMotion() && (window.state()?.visible ?? true) && !window.state()?.minimized);
  const elapsed = linkedSignal(() => { live(); return 0; });
  effect(() => {
    if (!live()) return;
    const start = Date.now();
    return subscribeAvatarClock(now => elapsed.set(Math.max(0, now - start)));
  });
  const failed = signal("");
  const photo = () => p.photo && p.photo !== failed() ? p.photo : "";
  return <View testID="waiting-avatar" role="image" accessibilityLabel={t(`正在等待${p.name ?? ""}回复`, `Waiting for ${p.name ?? "a reply"}`)}
    style={{ width: 63, height: 65 }}>
    <If when={photo()}>{src => <View style={{ position: "absolute", top: 21, left: 4, width: 39, height: 39, borderRadius: 20, overflow: "hidden" }}>
      <Image src={src()} onError={() => failed.set(src())} style={{ width: 39, height: 39, objectFit: "cover" }} />
    </View>}</If>
    <Canvas testID={live() ? "waiting-swim" : "waiting-still"} style={{ width: 63, height: 65 }} draw={cx => {
      const ms = elapsed(), art = mascots[p.mascot], tint = p.tint || art.fill;
      const { x, y, drift, lift, tilt } = strokes[photo() ? "photo" : p.mascot];
      cx.save();
      cx.scale(63 / 154, 65 / 158);
      cx.translate(6, 44);
      if (!photo()) {
        const wave = 1 - Math.abs(((ms / strokePeriod + .25) % 1) * 4 - 2);
        cx.save();
        cx.translate(53, 55 - lift * wave);
        cx.rotate(tilt * wave * Math.PI / 180);
        cx.translate(-53, -55);
        cx.fillStyle = marinePaint(tint);
        cx.fill(avatarBodyPath(p.mascot, ms, live(), strokePeriod).path);
        cx.fillStyle = "#292337";
        const pose = motion("thinking", ms, live(), p.mascot);
        for (const e of marineEyes(p.mascot, 0, pose.gazeX, pose.gazeY)) {
          cx.save();
          cx.translate(e.x, e.y);
          cx.scale(e.width, e.height * pose.eyeHeight);
          cx.fill(avatarEye);
          cx.restore();
        }
        cx.restore();
      }
      cx.fillStyle = photo() ? "#c5cfdf" : pale[tint] ?? pale[art.fill];
      const offset = [0, 3, drift * .65, drift * .55, drift, drift + 3];
      for (let j = 0; j < 2; j++) {
        // Both bubbles are visible immediately, including the reduced-motion still.
        const phase = ((ms + (j ? 450 : 2115)) % bubblePeriod) / bubblePeriod;
        const end = keys.findIndex(key => key > phase);
        if (end < 0) continue;
        const mix = (phase - keys[end - 1]) / (keys[end] - keys[end - 1]);
        const sample = (values: number[]) => values[end - 1] * (1 - mix) + values[end] * mix;
        cx.globalAlpha = sample(opacity);
        cx.beginPath();
        cx.arc(x + j * 6 + sample(offset), y + j * 5 - sample(rise), (j ? 5.9 : 8.8) * sample(size), 0, 2 * Math.PI);
        cx.fill();
      }
      cx.restore();
    }} />
  </View>;
}
