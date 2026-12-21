import { mascots } from "./sea-mascots";

// Keep persisted tint IDs independent of the visible palette.
export const marineColors = [
  { label: "珊瑚红", tint: mascots.ribbon.fill, fill: "#ff585c" },
  { label: "橙色", tint: mascots.octopus.fill, fill: "#ff9350" },
  { label: "蜜糖", tint: mascots.star.fill, fill: "#ffce45" },
  { label: "薄荷", tint: mascots.bell.fill, fill: "#19c4ae" },
  { label: "海蓝", tint: mascots.ray.fill, fill: "#399cf5" },
  { label: "靛蓝", tint: mascots.moon.fill, fill: "#6675ee" },
] as const;

const fills = new Map<string, string>(marineColors.map(color => [color.tint, color.fill]));

export function marinePaint(tint: string) {
  return fills.get(tint) ?? tint;
}
