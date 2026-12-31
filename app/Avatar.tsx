import { marineBody } from "./marine-body";
import { marineEyes } from "./marine-face";
import { marinePaint } from "./marine-paint";
import { Canvas, Image, computed, effect, linkedSignal, Path2D, reduceMotion, signal, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { avatarLabels, type AvatarState } from "./avatar-state";
import { createAvatarMotion } from "./avatar-art";
import { mascots, swimPeriod, swimmingPath, type Mascot } from "./sea-mascots";

// Unit-width capsule, centered on the eye, 2.7 times as tall as it is wide.
const eye = new Path2D("M-.5 -.85a.5 .5 0 0 1 1 0v1.7a.5 .5 0 0 1 -1 0Z");
type Outline = { path: Path2D; controls: number[] };
const paths = new Map<string, Outline>();
function bodyPath(kind: Mascot, time: number, moving: boolean, period = swimPeriod[kind]) {
  const frame = moving ? Math.floor((time % period) * 48 / period) : -1;
  const key = kind + frame;
  let path = paths.get(key);
  if (!path) {
    const d = moving ? swimmingPath(kind, frame * Math.PI * 2 / 48) : mascots[kind].path;
    path = { path: new Path2D(d), controls: d.match(/-?[0-9.]+/g)!.map(Number) };
    paths.set(key, path);
  }
  return path;
}

// Every cubic stays within its control polygon. Constrain only the displacement
// that would take a fin outside the canvas during a simultaneous lean and jump.
function fit(controls: number[], angle: number, sx: number, sy: number, x: number, y: number) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  let left = 0, right = 0, top = 0, bottom = 0;
  for (let i = 0; i < controls.length; i += 2) {
    const u = (controls[i] - 53) * sx, v = (controls[i + 1] - 55) * sy;
    const a = u * cos - v * sin, b = u * sin + v * cos;
    left = Math.min(left, a); right = Math.max(right, a);
    top = Math.min(top, b); bottom = Math.max(bottom, b);
  }
  const scale = Math.min(1, 116 / (right - left), 116 / (bottom - top));
  return { x: Math.max(1 - left * scale, Math.min(117 - right * scale, x)),
    y: Math.max(1 - top * scale, Math.min(117 - bottom * scale, y)), scale };
}

type Point = { x: number; y: number };
export function followPointer(last: Point & { attention: number }, target: Point | undefined, dt: number) {
  const x = target?.x ?? 0, y = target?.y ?? 0;
  const distance = Math.max(1, Math.hypot(x, y));
  const mix = 1 - Math.exp(-dt / 65);
  const attention = last.attention + (Number(!!target) - last.attention) * mix;
  if (!target && attention < .025) return { x: 0, y: 0, attention: 0 };
  return { x: last.x + (x / distance - last.x) * mix, y: last.y + (y / distance - last.y) * mix, attention };
}

// Share a bounded canvas clock; no timer remains when all avatars are paused/unmounted.
const readers = new Set<(now: number) => void>();
let timer: number | undefined;
function subscribe(read: (now: number) => void) {
  readers.add(read);
  timer ??= setInterval(() => { const now = Date.now(); for (const reader of readers) reader(now); }, 1000 / 30);
  return () => { readers.delete(read); if (!readers.size) { if (timer !== undefined) clearInterval(timer); timer = undefined; } };
}

export { bodyPath as avatarBodyPath, eye as avatarEye, subscribe as subscribeAvatarClock };

type AvatarProps = { swimStart?: number; state: AvatarState; size: number; static?: boolean; pauseIdle?: boolean; rosterPointer?: Point; engaged?: boolean; id?: string; mascot?: Mascot; tint?: string; name?: string; photo?: string };

const shakeDuration = 480;
export function photoPose(state: AvatarState, ms: number) {
  const wave = (period: number) => Math.sin(ms * 2 * Math.PI / period);
  let x = 0, y = 0, angle = 0, scale = 1;
  switch (state) {
    case "thinking": angle = 5 * wave(3200); break;
    case "responding": y = -.044 * wave(1450) ** 2; break;
    case "working": y = .031 * wave(3500); break;
    case "waiting": {
      const enter = Math.sin(Math.min(ms / 320, 1) * Math.PI / 2);
      angle = 10 * enter;
      scale += .06 * enter;
      break;
    }
    case "failed": x = .06 * wave(160) * Math.max(0, 1 - ms / shakeDuration); break;
  }
  return { x, y, angle, scale };
}

function PhotoAvatar(props: { avatar: AvatarProps; fail: (path: string) => void }) {
  const p = props.avatar;
  const window = currentWindow();
  const live = computed(() => !p.static && !reduceMotion() && (window.state()?.visible ?? true) && !(window.state()?.minimized ?? false));
  const state = computed(() => p.state);
  const gesture = computed(() => {
    const kind = state();
    const limit = kind === "failed" ? shakeDuration : kind === "waiting" ? 320 :
      kind === "thinking" || kind === "responding" || kind === "working" ? Infinity : 0;
    return { started: Date.now(), limit };
  });
  // Resume at the current pose. A finished gesture never restarts its clock.
  const elapsed = linkedSignal(() => {
    const { started, limit } = gesture();
    return live() ? Math.min(Date.now() - started, limit) : 0;
  });
  effect(() => {
    const { started, limit } = gesture();
    if (!live() || Date.now() - started >= limit) return;
    const stop = subscribe(now => {
      elapsed.set(Math.min(now - started, limit));
      if (now - started >= limit) stop();
    });
    return stop;
  });
  const pose = computed(() => photoPose(p.state, elapsed()));
  const diameter = () => Math.round(p.size * .82);
  return <View testID={p.id} role="image" accessibilityLabel={`${p.name ?? "小满"}，${avatarLabels[p.state]}`}
    style={{ width: p.size, height: p.size, alignItems: "center", justifyContent: "center" }}>
    <View testID={`${p.id ?? "avatar"}-photo-${p.state}-${live() ? "animated" : "still"}`}
      style={{ width: diameter(), height: diameter(), borderRadius: diameter() / 2, overflow: "hidden",
        transform: [{ translateX: pose().x * p.size }, { translateY: pose().y * p.size }, { rotate: `${pose().angle}deg` }, { scale: pose().scale }] }}>
      <Image src={p.photo!} onError={() => props.fail(p.photo!)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
    </View>
  </View>;
}

export function Avatar(p: AvatarProps) {
  const failed = signal("");
  return <If when={p.photo && p.photo !== failed()} else={<MarineAvatar avatar={p} />}>
    <PhotoAvatar avatar={p} fail={failed.set} />
  </If>;
}

function MarineAvatar(props: { avatar: AvatarProps }) {
  const p = props.avatar;
  const pointer = signal<Point | undefined>(undefined), window = currentWindow();
  const target = () => p.pauseIdle ? p.rosterPointer : pointer() ?? (p.engaged ? { x: .6, y: -.5 } : undefined);
  const enabled = computed(() => !p.static && !reduceMotion() && (window.state()?.visible ?? true) && !(window.state()?.minimized ?? false));
  // A resting gaze lets an idle avatar sleep, so only external pauses reset the gaze.
  const gaze = linkedSignal(() => { enabled(); return { x: 0, y: 0, attention: 0 }; });
  // A reply can end before the first clock tick. Reserve the tail on the
  // state transition itself, so sleeping never cuts off a hop or a turn.
  let previousState = p.state;
  const landing = linkedSignal((): number => {
    const before = previousState;
    previousState = p.state;
    return enabled() && p.pauseIdle && p.state === "idle" &&
      (before === "responding" || before === "working") ? 1050 : 0;
  });
  const awake = computed(() => landing() > 0 || !!p.swimStart || !p.pauseIdle || p.state !== "idle" || !!target() || gaze().attention > 0);
  const live = computed(() => enabled() && awake());
  const elapsed = linkedSignal(() => { live(); return 0; });
  const motion = createAvatarMotion(p.state);
  let strokeTime = 0, sampled = 0;
  effect(() => {
    if (!live()) return;
    let previous = Date.now();
    return subscribe(now => {
      const dt = Math.max(0, now - previous);
      previous = now;
      gaze.set(followPointer(gaze(), target(), dt));
      elapsed.update(t => t + dt);
      if (landing() > 0) landing.update(left => Math.max(0, left - dt));
    });
  });
  function track({ position }: { position: Point }) {
    if (!p.pauseIdle && !p.static) pointer.set({ x: 2 * position.x / p.size - 1, y: 2 * position.y / p.size - 1 });
  }
  return <View testID={p.id} accessibilityLabel={`${p.name ?? "小满"}，${avatarLabels[p.state]}`} role="image" onMouseEnter={track} onMouseMove={track} onMouseLeave={() => pointer.set(undefined)} style={{ width: p.size, height: p.size }}>
    <Canvas testID={`${p.id ?? "avatar"}-${p.state}-${live() ? "animated" : "still"}`} style={{ width: p.size, height: p.size }} draw={cx => {
      const kind = p.mascot ?? "octopus", art = mascots[kind];
      const time = elapsed(), moving = live(), pose = motion(p.state, time, moving, kind);
      const look = gaze(), focus = look.attention;
      // Integrate speed changes so entering work never jumps to a different fin pose.
      if (!moving || time < sampled) strokeTime = 0;
      else strokeTime += (time - sampled) * (1 + .65 * pose.boost);
      sampled = time;
      const ms = moving && p.swimStart ? Date.now() - p.swimStart : Infinity;
      const kick = ms < 485 ? Math.sin(Math.PI * Math.max(0, ms - 60) / 425) : 0;
      const blink = ms < 110 ? 1 - .85 * Math.sin(Math.PI * ms / 110) : 1;
      const stroke = strokeTime + .30 * swimPeriod[kind] * kick;
      const phase = stroke * 2 * Math.PI / swimPeriod[kind];
      const body = marineBody(kind, phase, pose.jump, pose.boost, pose.lean, pose.turn);
      const dx = pose.gazeX * (1 - focus) + 7 * look.x;
      const dy = pose.gazeY * (1 - focus) + 4 * look.y;
      const zoom = kind === "ray" ? .99 : 1 + .02 * focus;
      const profile = 1 - (kind === "ray" ? .64 : .38) * Math.sin(pose.turn) ** 2;
      const angle = (pose.angle + body.angle + look.x * (kind === "star" ? 7 : 3)) * Math.PI / 180;
      const sx = zoom * body.scaleX * profile * (1 - .04 * kick), sy = zoom * body.scaleY * (1 + .05 * kick);
      const outline = bodyPath(kind, stroke, moving);
      const placement = fit(outline.controls, angle, sx, sy, 59 + pose.x + body.x,
        61 + pose.y + body.y - focus * (2 + Math.sin(phase)));
      cx.save();
      cx.scale(p.size / 118, p.size / 118);
      cx.translate(placement.x, placement.y);
      cx.rotate(angle);
      cx.scale(sx * placement.scale, sy * placement.scale);
      cx.translate(-53, -55);
      cx.fillStyle = marinePaint(p.tint ?? art.fill);
      cx.fill(outline.path);
      cx.fillStyle = "#292337";
      for (const e of marineEyes(kind, pose.turn, dx, dy)) {
        if (e.width < .1) continue;
        cx.save();
        cx.translate(e.x, e.y);
        cx.scale(e.width, e.height * pose.eyeHeight * blink * (1 + .16 * focus));
        cx.fill(eye);
        cx.restore();
      }
      cx.restore();
    }} />
  </View>;
}
