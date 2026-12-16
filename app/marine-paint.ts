import type { CanvasRenderingContext2D } from "nsh";
import { mascots } from "./sea-mascots";

// The saved solid color identifies the palette, independent of the animal.
const gradients = new Map<string, [string, string, string]>([
  [mascots.octopus.fill, ["#ffda60", "#ff6740", "#fa167f"]],
  [mascots.star.fill, ["#eaff42", "#ffcc12", "#ff601e"]],
  [mascots.bell.fill, ["#c7ff31", "#16ed9a", "#009ac9"]],
  [mascots.ray.fill, ["#40ffe0", "#00c6ff", "#5b39ff"]],
  [mascots.moon.fill, ["#79eeff", "#a381ff", "#ed20fe"]],
  [mascots.ribbon.fill, ["#ffb394", "#ff4dbe", "#8232fa"]],
]);

export function marinePaint(cx: CanvasRenderingContext2D, tint: string, size: number) {
  const stops = gradients.get(tint);
  if (!stops) return tint;
  const paint = cx.createLinearGradient(size * .3, size * .1, size * .7, size * .9);
  paint.addColorStop(0, stops[0]);
  paint.addColorStop(.48, stops[1]);
  paint.addColorStop(1, stops[2]);
  return paint;
}
