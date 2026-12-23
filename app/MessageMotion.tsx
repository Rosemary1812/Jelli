import { createAnimatedValue, Easing, reduceMotion, type ViewStyle } from "nsh";

// Animate the already measured row. Changing its height would move the list's
// bottom anchor again on every frame, particularly as Markdown streams in.
export function createMessageMotion(kind: "first" | "send" | "reply", active: boolean) {
  const user = kind !== "reply";
  const progress = active && !reduceMotion() ? createAnimatedValue(0) : undefined;
  const style: ViewStyle = !progress ? {} : kind === "first" ? {
    opacity: progress,
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [31, 0] }) }],
  } : {
    opacity: progress.interpolate({ inputRange: [0, 0.75, 1], outputRange: [0.22, 1, 1] }),
    transformOrigin: user ? "right bottom" : "left bottom",
    transform: [
      { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [user ? -38 : 0, 0] }) },
      { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [user ? 51 : 10, 0] }) },
      { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [user ? 0.86 : 0.78, 1] }) },
    ],
  };
  let started = false;
  function start() {
    if (!progress || started) return;
    started = true;
    if (reduceMotion()) progress.set(1);
    else progress.timing(1, { delay: kind === "first" ? 360 : 0, duration: kind === "first" ? 265 : user ? 360 : 310, easing: Easing.out(Easing.cubic) });
  }
  return { style, start };
}
