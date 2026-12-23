import { createAnimatedValue, Easing, reduceMotion, type ViewStyle } from "nsh";

// Animate the already measured row. Changing its height would move the list's
// bottom anchor again on every frame, particularly as Markdown streams in.
export function createMessageMotion(kind: "first" | "send" | "reply" | "dive", active: boolean) {
  const user = kind === "send" || kind === "first";
  const progress = active && !reduceMotion() ? createAnimatedValue(0) : undefined;
  const style: ViewStyle = !progress ? {} : kind === "dive" ? {
    opacity: progress.interpolate({ inputRange: [0, 90, 220, 350], outputRange: [0, 0, .75, 1] }),
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 90, 220, 350], outputRange: [6, 6, 1.5, 0] }) }],
  } : kind === "first" ? {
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
    if (reduceMotion()) progress.set(kind === "dive" ? 350 : 1);
    else if (kind === "dive") progress.timing(350, { duration: 350, easing: Easing.linear });
    else progress.timing(1, { delay: kind === "first" ? 360 : 0, duration: kind === "first" ? 265 : user ? 360 : 310, easing: Easing.out(Easing.cubic) });
  }
  const textOpacity = kind === "dive"
    ? progress?.interpolate({ inputRange: [0, 230, 350], outputRange: [0, 0, 1] })
    : undefined;
  return { style, start, textOpacity };
}
