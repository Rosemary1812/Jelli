import { computed, createAnimatedValue, Easing, effect, linkedSignal, reduceMotion, signal } from "nsh";

const swim = Easing.bezier(.32, 0, .18, 1);

export function createWelcome(p: {
  owner: () => string;
  empty: () => boolean;
  sending: () => boolean;
  height: () => number;
  transcriptTop: () => number;
  width: () => number;
  hintWidth: () => number;
  prompt: () => boolean;
}) {
  const footer = signal(74);
  const departure = linkedSignal<{ id: string; started: number } | null>(() => { p.owner(); return null; });
  const width = computed(() => Math.min(p.hintWidth(), p.width() - 144));
  // Leave space for the controls above and expand taller drafts around their center.
  // Clearing a multiline draft can shrink the composer before the first message arrives.
  const measured = computed<{ owner: string; height: number }>(last => {
    const owner = p.owner();
    return p.sending() && last?.owner === owner ? last : { owner, height: footer() };
  });
  const room = () => p.height() - p.transcriptTop() - measured().height;
  const centered = computed(() => p.empty() && room() >= 152);
  const gap = () => centered() ? Math.min(room() - 132, Math.round((room() + 24) / 2)) : 0;
  const top = () => centered() ? p.transcriptTop() + room() - gap() - 133 : 0;
  const showHint = computed(() => centered() && width() >= 170 && p.prompt());
  // Keep the bubble mounted through its fade, never across agent switches.
  const hint = computed<{ id: string; show: boolean; fade: boolean }>(last => {
    const id = p.owner(), show = showHint();
    return { id, show, fade: !!last?.show && last.id === id && !show && centered() && !reduceMotion() };
  });
  const visible = linkedSignal(() => hint().show || hint().fade);
  const hintOpacity = createAnimatedValue(0);
  const side = createAnimatedValue(0);
  const rise = createAnimatedValue(0);
  const sway = createAnimatedValue(0);
  const scale = createAnimatedValue(1);
  const descent = createAnimatedValue(0);
  let owner = "";
  effect(() => {
    const id = p.owner(), instant = reduceMotion() || owner !== id;
    owner = id;
    if (instant) {
      rise.set(0); sway.set(0); scale.set(1); descent.set(0);
    }
    const show = hint().show, offset = show ? -(width() + 18) / 2 : 0;
    if (instant || !centered()) {
      if (!instant && departure()) side.timing(0, { duration: 280, easing: swim });
      else side.set(offset);
      hintOpacity.set(Number(show));
      return;
    }
    side.timing(offset, { duration: 370, delay: show ? 0 : 70, easing: swim });
    hintOpacity.timing(Number(show), { duration: 175, delay: show ? 225 : 0 }).then(({ finished }) => {
      if (finished && !show && !showHint()) visible.set(false);
    });
  });
  function depart(id: string) {
    if (!centered() || reduceMotion()) return;
    // Start at the previous layout's coordinates when the transcript takes its space.
    const y = top();
    const started = Date.now();
    // The first compositor frame can precede the first keyframe sample.
    rise.set(y);
    scale.set(1.5);
    descent.set(-gap());
    departure.set({ id, started });
    rise.keyframes([y, { offset: .125, value: y + 7, easing: swim }, 0], { duration: 485 });
    sway.keyframes([0, { offset: .38, value: -10 }, 0], { duration: 485 });
    scale.keyframes([1.5, { offset: .125, value: 1.46, easing: swim }, 1], { duration: 485 });
    descent.keyframes([-gap(), { offset: .13, value: -gap() + 3, easing: swim }, 0], { duration: 520 })
      .then(() => { if (departure()?.started === started) departure.set(null); });
  }
  return { centered, gap, top, width, visible, footer, hintOpacity, side, rise, sway, scale, descent, departure, depart };
}
