import { marineEyes } from "./marine-face";
import { expect, test } from "nsh/test";
import { marineBody } from "./marine-body";
import { mascots, type Mascot } from "./sea-mascots";

const kinds = Object.keys(mascots) as Mascot[];

test("every animal coils, stretches, then relaxes at the apex", () => {
  for (const kind of kinds) {
    const sample = (jump: number) => marineBody(kind, 0, jump, 0, 0, 0);
    expect(sample(0)).toEqual({ x: 0, y: 0, angle: 0, scaleX: 1, scaleY: 1 });
    const coil = sample(-1), lift = sample(.5), peak = sample(1);
    expect(coil.y > 0 && coil.scaleY < 1 && coil.scaleX > 1).toBe(true);
    expect(lift.y < 0 && lift.scaleY > 1 && lift.scaleX < 1).toBe(true);
    expect(peak.y < lift.y && peak.scaleY === 1).toBe(true);
  }
});

test("each animal has a distinct stroke and recovers its balance after turning", () => {
  const strokes = new Set<string>();
  for (const kind of kinds) {
    const sample = (turn: number) => marineBody(kind, Math.PI / 2, 0, 1, 0, turn);
    strokes.add(JSON.stringify(sample(0)));
    expect(Math.abs(sample(Math.PI / 2).angle - sample(0).angle) >= 5).toBe(true);
    expect(Math.abs(sample(Math.PI * 2).angle - sample(0).angle) < .001).toBe(true);
  }
  expect(strokes.size).toBe(kinds.length);
});

test("a turn foreshortens the far eye, hides the face and returns to front", () => {
  for (const kind of kinds) {
    const eyes = (angle: number) => marineEyes(kind, angle, 0, 0);
    const front = eyes(0), side = eyes(Math.PI / 2), back = eyes(Math.PI);
    expect(side[0].width > 0 && side[0].width < front[0].width).toBe(true);
    expect(side[1].width).toBe(0);
    expect(back.every(e => e.width === 0)).toBe(true);
    expect(eyes(2 * Math.PI).every((e, i) => Math.abs(e.x - front[i].x) < .001)).toBe(true);
  }
});
