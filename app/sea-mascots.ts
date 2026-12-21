export const mascots = {
  octopus: {
    fill: "#ff7054ff", previousFill: "#eea58f85",
    eyes: [[40, 50], [53, 49]], eyeWidth: 6.5,
    path: "M28 54 C21 42 21 29 29 20 C38 9 56 9 68 17 C81 26 83 40 78 54 C75 63 75 70 81 71 C88 73 94 65 93 59 C92 55 96 55 99 59 C105 68 97 80 88 83 C79 87 72 80 69 81 C67 83 75 88 79 88 C85 89 80 96 74 96 C63 96 58 85 55 84 C51 83 54 96 47 99 C38 103 37 94 38 87 C39 81 36 82 33 86 C27 94 18 92 16 87 C14 83 18 82 22 80 C27 77 26 73 23 74 C13 79 5 74 4 65 C3 60 5 56 8 57 C11 58 9 64 15 66 C24 70 32 62 28 54 Z",
  },
  moon: {
    fill: "#a486ffff", previousFill: "#a397dd85",
    eyes: [[56, 43], [69, 44]], eyeWidth: 6.5,
    path: "M5 50 C11 31 32 20 55 21 C78 21 98 36 103 52 C106 61 91 62 80 62 C76 62 79 70 83 73 C90 80 86 87 82 85 C84 79 72 76 71 69 C70 64 66 64 62 64 C58 67 60 74 63 80 C66 87 63 93 59 94 C54 95 59 89 56 83 C52 77 47 72 49 64 C46 63 41 63 38 63 C34 68 37 72 37 78 C38 83 35 86 32 86 C29 86 32 82 30 77 C27 70 27 67 29 62 C18 61 2 60 5 50 Z",
  },
  bell: {
    fill: "#20d6a5ff", previousFill: "#80cabb85",
    eyes: [[45, 46], [57, 47]], eyeWidth: 6,
    path: "M24 61 C32 51 29 34 37 22 C43 12 53 9 62 13 C77 18 73 37 78 53 C80 60 86 66 83 70 C80 73 74 71 70 69 C66 67 68 78 70 84 C71 88 68 91 65 88 C61 84 63 72 60 71 C57 70 55 74 53 73 C50 76 53 86 51 96 C50 102 44 102 44 96 C47 84 45 73 43 72 C40 71 38 73 36 72 C33 74 35 83 31 86 C28 88 26 85 28 81 C31 74 30 70 28 69 C22 69 21 66 24 61 Z",
  },
  ribbon: {
    fill: "#ff69a8ff", previousFill: "#e6a0bf85",
    eyes: [[47, 44], [59, 41]], eyeWidth: 6,
    path: "M12 55 C16 38 36 22 57 17 C74 13 92 16 98 26 C103 33 94 40 84 44 C73 49 66 55 69 62 C72 68 90 68 89 81 C88 90 76 95 67 96 C64 96 64 95 67 93 C78 87 81 81 76 77 C70 72 58 72 56 62 C55 59 56 57 56 55 C50 56 45 60 45 64 C44 70 54 73 54 81 C54 88 44 94 34 94 C31 94 32 92 34 91 C43 87 46 82 42 78 C36 73 31 69 34 61 C23 64 9 66 12 55 Z",
  },
  ray: {
    fill: "#36b5ffff", previousFill: "#83b9dd85",
    eyes: [[46, 41], [58, 40]], eyeWidth: 6,
    path: "M2 37 C12 37 21 42 31 37 C40 33 42 22 48 20 C54 18 58 26 64 29 C75 33 91 26 103 19 C108 16 109 20 106 27 C99 47 84 62 64 67 C58 69 62 77 68 81 C77 86 83 93 80 101 C79 104 77 104 77 100 C77 91 66 89 59 84 C53 80 51 75 49 70 C48 68 45 69 41 68 C23 66 7 53 1 42 C-1 39 0 37 2 37 Z",
  },
  star: {
    fill: "#ffbf28ff", previousFill: "#d9b56f85",
    eyes: [[46, 52], [59, 53]], eyeWidth: 6.5,
    path: "M44 35 C49 27 48 11 56 8 C63 6 61 20 63 28 C64 35 67 38 72 38 C80 38 93 31 97 36 C102 42 88 52 82 57 C76 61 76 65 80 72 C84 80 91 88 86 92 C81 96 70 87 63 83 C57 79 53 78 48 82 C41 87 34 96 28 93 C22 89 29 76 30 68 C31 62 29 59 22 57 C15 54 4 51 6 45 C8 39 23 41 32 41 C38 41 41 40 44 35 Z",
  },
} as const;
export type Mascot = keyof typeof mascots;

// Profiles saved the swatch value itself. Keep the same color selected across palette changes.
const previousColors = new Map<string, string>(Object.values(mascots).map(m => [m.previousFill, m.fill]));

export function mascotTint(kind: Mascot, saved?: string) {
  return saved ? previousColors.get(saved) ?? saved : mascots[kind].fill;
}

const companions = ["moon", "bell", "ribbon", "ray", "star"] as const;
export function mascotForAgent(id: string, mainId?: string): Mascot {
  if (!mainId || !id || id === mainId) return "octopus";
  const hash = Array.from(id).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return companions[hash % companions.length] ?? "octopus";
}

// Milliseconds per stroke.
export const swimPeriod: Record<Mascot, number> = {
  octopus: 2200, moon: 3400, bell: 1650, ribbon: 2850, ray: 2450, star: 1900,
};

// The silhouettes contain absolute Bézier coordinate pairs. Weight each stroke
// toward the extremities, leaving the face anchored. Phase zero is the rest pose.
export function swimmingPath(kind: Mascot, phase: number): string {
  const wave = Math.sin(phase), ripple = Math.sin(2 * phase);
  return mascots[kind].path.replace(/(-?\d+) (-?\d+)/g, (_, xText: string, yText: string) => {
    const x = Number(xText), y = Number(yText);
    const lower = Math.max(0, (y - 56) / 40), edge = (x - 53) / 53;
    let dx = 0, dy = 0;
    switch (kind) {
      case "octopus": {
        // Alternating arm curls, with a quicker flick at the outer tips.
        const arm = Math.max(lower, y > 50 ? edge * edge : 0);
        dx = arm * (3 * wave - 2 * edge * ripple);
        dy = arm * (5 * wave * Math.cos(6 * edge) + 2 * ripple * Math.sin(6 * edge));
        break;
      }
      case "moon":
        // Wide, slow contractions of the entire dome.
        dx = -5 * edge * wave + 4 * lower * ripple;
        dy = (51 - y) * .13 * wave;
        break;
      case "bell":
        // A short squeeze at the skirt sends the tassels outward.
        dx = edge * (12 * lower - 9 * Math.max(0, 1 - Math.abs(y - 67) / 21)) * wave;
        dy = lower * (1.8 * wave + .7 * ripple);
        break;
      case "ribbon":
        // The two trailing ribbons bend back on themselves in an S.
        dx = lower * (10 * wave * Math.cos(4 * lower) + 5 * ripple * Math.sin(4 * lower));
        dy = lower * 4 * edge * ripple;
        break;
      case "ray":
        // Fold the fins inward at both ends of a stroke, counter-steer with the tail.
        dy = 11 * edge * edge * wave * Math.max(0, 1 - lower);
        dx = -6 * edge * edge * edge * wave * wave - 8 * lower * ripple;
        break;
      case "star": {
        // Bend the raised arm and rock on alternate feet.
        const top = Math.max(0, (37 - y) / 29);
        dx = 8 * top * wave + 4 * lower * ripple;
        dy = -9 * edge * Math.abs(edge) * wave + 5 * lower * edge * ripple;
        break;
      }
    }
    return (x + dx).toFixed(2) + " " + (y + dy).toFixed(2);
  });
}
