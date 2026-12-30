import type { Mascot } from "./sea-mascots";

// Body travel in the 118-unit avatar, synchronized to the silhouette's stroke.
// Stretch peaks in transit and relaxes at the apex. Crouching lowers the centre
// to keep the feet or tentacles near their starting height.
export function marineBody(kind: Mascot, phase: number, jump: number, boost: number, lean: number, turn: number) {
  const stroke = Math.sin(phase), bank = Math.sin(turn);
  const rise = Math.max(0, jump), crouch = Math.max(0, -jump);
  const flight = 4 * rise * (1 - rise);
  let x = 0, y = 0, angle = 0;
  let stretch = .075 * flight - .12 * crouch;
  switch (kind) {
    case "octopus":
      // Push off on the arms, then tuck them under the head.
      stretch += .025 * stroke + .035 * flight;
      y = -10 * rise - 2 * stroke;
      angle = -5 * rise + 6 * bank;
      break;
    case "moon":
      // The wide dome already narrows on the upstroke.
      y = -9 * rise - (3 + boost) * stroke;
      angle = 3 * Math.sin(2 * phase) - 7 * bank;
      break;
    case "bell":
      // A brief jet at the narrowest point of the skirt.
      stretch += .04 * stroke;
      y = -9 * rise - (2 + boost) * stroke * (1 + .5 * stroke);
      angle = 5 * stroke + 8 * bank;
      break;
    case "ribbon":
      // Lead the trailing ribbons with a sideways sweep.
      x = (3 + boost) * stroke;
      y = -10 * rise - 2 * Math.sin(2 * phase);
      angle = 6 * stroke - 10 * bank + 5 * rise;
      break;
    case "ray":
      // Bank into a turn without widening the wing span.
      stretch *= .55;
      y = -7 * rise - 2 * stroke;
      angle = -3 * stroke + 15 * bank + 4 * rise;
      break;
    case "star":
      // Roll halfway to the next arm and unwind as the face returns.
      stretch *= .65;
      y = -8 * rise;
      angle = 7 * stroke + 18 * (1 - Math.cos(turn)) - 10 * rise;
      break;
  }
  const size = 1 + (kind === "ray" ? .015 : .05) * lean;
  const width = kind === "ray" || kind === "moon" ? .25 : .65;
  return { x, y: y + 4 * crouch - 2 * lean, angle, scaleX: size - width * stretch, scaleY: size + stretch };
}
