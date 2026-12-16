import { marinePaint } from "./marine-paint";
import { Canvas, cleanup, computed, effect, Path2D, reduceMotion, signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { avatarLabels, type AvatarState } from "./avatar-state";
import { createAvatarMotion } from "./avatar-art";
import { mascots, swimmingPath, type Mascot } from "./sea-mascots";

// Unit-width capsule, centered on the eye, 2.7 times as tall as it is wide.
const eye = new Path2D("M-.5 -.85a.5 .5 0 0 1 1 0v1.7a.5 .5 0 0 1 -1 0Z");
const paths = new Map<string, Path2D>();
function bodyPath(kind: Mascot, time: number, moving: boolean) {
  const frame = moving ? Math.floor((time % 3000) * 48 / 3000) : -1;
  const key = kind + frame;
  let path = paths.get(key);
  if (!path) {
    path = new Path2D(moving ? swimmingPath(kind, frame * Math.PI * 2 / 48) : mascots[kind].path);
    paths.set(key, path);
  }
  return path;
}

// Share a bounded canvas clock; no timer remains when all avatars are paused/unmounted.
const readers = new Set<(now: number) => void>();
let timer: number | undefined;
function subscribe(read: (now: number) => void) {
  readers.add(read);
  timer ??= setInterval(() => { const now = Date.now(); for (const reader of readers) reader(now); }, 1000 / 30);
  return () => { readers.delete(read); if (!readers.size) { if (timer !== undefined) clearInterval(timer); timer = undefined; } };
}
export function Avatar(p: { state: AvatarState; size: number; static?: boolean; engaged?: boolean; id?: string; mascot?: Mascot; tint?: string; name?: string }) {
  const hovered = signal(false), window = currentWindow();
  const live = computed(() => !p.static && !reduceMotion() && (window.state()?.visible ?? true) && !(window.state()?.minimized ?? false));
  const elapsed = signal(0);
  const motion = createAvatarMotion(p.state);
  effect(() => {
    if (!live()) return;
    let previous = Date.now();
    return subscribe(now => { elapsed.update(t => t + now - previous); previous = now; });
  });
  return <View testID={p.id} accessibilityLabel={`${p.name ?? "小满"}，${avatarLabels[p.state]}`} role="image" onMouseEnter={() => hovered.set(true)} onMouseLeave={() => hovered.set(false)} style={{ width: p.size, height: p.size }}>
    <Canvas testID={`${p.id ?? "avatar"}-${p.state}-${live() ? "animated" : "still"}`} style={{ width: p.size, height: p.size }} draw={cx => {
      const kind = p.mascot ?? "octopus", art = mascots[kind];
      const time = elapsed(), moving = live(), pose = motion(p.state, time, moving);
      const zoom = moving && (hovered() || p.engaged) ? 1.025 : 1;
      cx.save();
      cx.scale(p.size / 118, p.size / 118);
      cx.translate(59 + pose.x, 61 + pose.y);
      cx.rotate(pose.angle * Math.PI / 180);
      cx.scale(zoom, zoom);
      cx.translate(-53, -55);
      cx.fillStyle = marinePaint(cx, p.tint ?? art.fill, 106);
      cx.fill(bodyPath(kind, time, moving));
      cx.fillStyle = "#292337";
      for (const [x, y] of art.eyes) {
        cx.save();
        cx.translate(x + pose.gazeX, y + pose.gazeY);
        cx.scale(art.eyeWidth, art.eyeWidth * pose.eyeHeight);
        cx.fill(eye);
        cx.restore();
      }
      cx.restore();
    }} />
  </View>;
}
