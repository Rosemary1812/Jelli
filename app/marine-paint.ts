import type { CanvasRenderingContext2D } from "nsh";
import { mascots } from "./sea-mascots";

// Keep saved tint IDs stable. Each swatch uses the same translucent
// highlight, body and shaded edge as its avatar.
export const marineColors = [
  { label: "樱粉", tint: mascots.ribbon.fill, light: "#ffe1edeb", body: "#f7b7d0d9", shade: "#eb95b5a8" },
  { label: "珊瑚", tint: mascots.octopus.fill, light: "#ffe9d7eb", body: "#ffc697d9", shade: "#f39b6ba8" },
  { label: "蜜糖", tint: mascots.star.fill, light: "#fff5d6eb", body: "#ffe194d9", shade: "#eeb951a8" },
  { label: "薄荷", tint: mascots.bell.fill, light: "#d6faeeeb", body: "#96e8cfd9", shade: "#48c59fa8" },
  { label: "海蓝", tint: mascots.ray.fill, light: "#d6efffeb", body: "#9dd7ffd9", shade: "#54b0e7a8" },
  { label: "香芋", tint: mascots.moon.fill, light: "#f0e1ffeb", body: "#d9b5f7d9", shade: "#b881dda8" },
] as const;

const gradients = new Map<string, typeof marineColors[number]>(
  marineColors.map(color => [color.tint, color]),
);

export function marinePaint(cx: CanvasRenderingContext2D, tint: string, size: number) {
  const color = gradients.get(tint);
  if (!color) return tint;
  const x = size * .43, y = size * .23;
  const paint = cx.createRadialGradient(x, y, 0, x, y, size * .76);
  paint.addColorStop(0, color.light);
  paint.addColorStop(.6, color.body);
  paint.addColorStop(1, color.shade);
  return paint;
}
