import { createAnimatedValue, Easing, reduceMotion, type ViewStyle } from "nsh";

// Animate the already measured row. Changing its height would move the list's
// bottom anchor again on every frame, particularly as Markdown streams in.
export function createMessageMotion(kind: "first" | "send" | "reply" | "dive", active: boolean, thread: boolean) {
  const progress = active && !reduceMotion() ? createAnimatedValue(0) : undefined;
  // Main conversation rows travel with the native scroll, without a second lift.
  const lift = kind === "first" ? 31 : !thread ? 0 : kind === "send" ? 16 : 6;
  const style: ViewStyle = !progress ? {} : {
    opacity: progress,
    transform: !lift ? undefined : [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [lift, 0] }) }],
  };
  let started = false;
  function start() {
    if (!progress || started) return;
    started = true;
    if (reduceMotion()) progress.set(1);
    // Keep the welcome composer in sync. Give the departing avatar a short
    // head start, then reveal the reply and its text together.
    else progress.timing(1, {
      delay: kind === "first" ? 360 : kind === "dive" ? 60 : 0,
      duration: kind === "first" ? 265 : !thread ? 140 : kind === "send" ? 220 : 160,
      easing: Easing.out(Easing.cubic),
    });
  }
  return { style, start };
}
