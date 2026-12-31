import { mascots, type Mascot } from "./sea-mascots";

// Horizontal radius of the face at eye level. The ribbon and star have narrow waists.
const radius: Record<Mascot, number> = {
  octopus: 14, moon: 18, bell: 17, ribbon: 15, ray: 18, star: 15,
};

// Project the two eyes separately on the curved face. The far eye disappears
// first at the horizon, and both are occluded while the back is visible.
export function marineEyes(kind: Mascot, turn: number, dx: number, dy: number) {
  const art = mascots[kind], r = radius[kind];
  const center = (art.eyes[0][0] + art.eyes[1][0]) / 2;
  return art.eyes.map(([x, y]) => {
    const rest = Math.asin((x - center) / r);
    const yaw = rest + turn + dx / r;
    const depth = Math.max(0, Math.cos(yaw) / Math.cos(rest));
    // Keep the capsules within the swept wing, narrow skirt and arm notches.
    const edge = Math.abs(Math.sin(yaw));
    const lift = kind === "moon" ? 3 * edge ** 2 : kind === "ray" ? 2 + 5 * edge : kind === "ribbon" ? -3.5 : kind === "star" ? 1 : 0;
    const room = kind === "ray" || kind === "ribbon" || kind === "star" ? .94 - .22 * edge : 1;
    return { x: center + r * Math.sin(yaw), y: y + lift + dy * room,
      width: art.eyeWidth * Math.min(1.05, depth), height: art.eyeWidth * room * Math.min(1, depth * 1.6) };
  });
}
