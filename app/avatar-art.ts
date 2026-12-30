import type { AvatarState } from "./avatar-state";
import type { Mascot } from "./sea-mascots";

const resting = { tilt: 0, gazeX: 0, gazeY: 0, eyeHeight: 1, sway: 1.3, nod: 0, scan: 1, sink: 0, lean: 0, boost: 0 };
type Pose = typeof resting;
const poses: Record<AvatarState, Pose> = {
  idle: resting,
  thinking: { ...resting, tilt: -5, gazeX: 2, gazeY: -3, eyeHeight: .9, sway: 3.7, scan: .8 },
  responding: { ...resting, nod: 4, eyeHeight: 1.06, scan: .32 },
  working: { ...resting, gazeX: 1.4, gazeY: -1, sway: 2.5, scan: .72, boost: 1 },
  sending: { ...resting, tilt: 2, gazeX: 2, eyeHeight: 1.12, scan: 0 },
  queued: { ...resting, gazeX: -1.5, eyeHeight: .72, scan: .5 },
  waiting: { ...resting, tilt: -2, gazeY: -1, eyeHeight: 1.22, scan: 0, lean: 1 },
  failed: { ...resting, tilt: 4, gazeY: 2, eyeHeight: .55, scan: 0, sink: 5 },
  interrupted: { ...resting, gazeX: -2, eyeHeight: .45, scan: 0, sink: 3 },
};

const tau = Math.PI * 2;
function ease(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}
function pulse(t: number, center: number, radius: number) {
  return ease(1 - Math.abs(t - center) / radius);
}

// The first dip loads the stroke. Settle with a shorter compression on landing.
function hop(t: number) {
  return -.8 * pulse(t, 90, 90) + pulse(t, 300, 155) - .35 * pulse(t, 480, 86);
}

// Stagger glances and blinks across the different animals in a group.
const offset: Record<Mascot, number> = {
  octopus: 0, moon: 3330, bell: 780, ribbon: 5870, ray: 9400, star: 11730,
};
function glance(t: number) {
  const phase = t % 14500;
  const hold = (start: number, span: number) =>
    ease((phase - start) / 145) - ease((phase - start - span) / 260);
  return 5 * hold(640, 830) - 5 * hold(3650, 1070) + 3.5 * hold(5050, 410) - 4 * hold(10400, 720);
}

export function createAvatarMotion(initial: AvatarState) {
  let state = initial, from = poses[state], changed = -Infinity, last = 0;
  let received = -Infinity, finished = -Infinity, turned = -Infinity, failed = -Infinity;
  let pendingSend = false;
  let previousJump = 0;

  function jumpAt(time: number, kind: Mascot) {
    const done = time - finished, arrival = time - received;
    let jump = 0;
    if (state === "idle") {
      jump = hop(done) + .6 * hop(done - 410)
        + ease((done - 980) / 360) * .45 * hop((time + offset[kind]) % 19400 - 8100);
    } else if (state === "sending" || state === "queued" || state === "thinking" || state === "responding") {
      jump = hop(arrival);
    }
    const weight = ease((time - changed) / 90);
    return weight === 1 ? jump : previousJump + (jump - previousJump) * weight;
  }

  function sample(time: number): Pose {
    const to = poses[state], elapsed = time - changed;
    if (elapsed >= 400) return to;
    const mix = (key: keyof Pose, duration = 400) =>
      from[key] + (to[key] - from[key]) * ease(elapsed / duration);
    return { tilt: mix("tilt"), gazeX: mix("gazeX", 160), gazeY: mix("gazeY", 160),
      eyeHeight: mix("eyeHeight", 200), sway: mix("sway"), nod: mix("nod"), scan: mix("scan", 160),
      sink: mix("sink"), lean: mix("lean"), boost: mix("boost") };
  }

  return (next: AvatarState, time: number, moving: boolean, kind: Mascot = "octopus") => {
    if (!moving || time < last) {
      state = next;
      changed = received = finished = turned = failed = -Infinity;
      pendingSend = false;
    } else if (next !== state) {
      previousJump = jumpAt(time, kind);
      from = sample(time);
      changed = time;
      // Carry a single reaction through sending → queued → thinking, even for fast replies.
      const incoming = state === "idle" || state === "failed" || state === "interrupted" || state === "queued";
      if (next === "sending" || (next === "thinking" && incoming && !pendingSend)) received = time;
      pendingSend = next === "sending" || (next === "queued" && pendingSend);
      if (next === "idle") finished = state === "responding" ? time : -Infinity;
      // Finish a turn in flight so a status change never snaps a back-facing animal to front.
      if (next === "working" && time - turned >= 960) turned = time;
      if (next === "failed" && time - failed >= 600) failed = time;
      state = next;
    }
    last = time;
    const pose = sample(time);
    const t = time + offset[kind];
    const slow = moving ? Math.sin(t * tau / 6000) : 0;
    const wave = moving ? Math.sin(t * tau / 3000) : 0;
    const nod = moving ? pose.nod * (1 - Math.cos(time * tau / 1100)) / 2 : 0;
    const phase = t % 17300;
    const blink = moving ? Math.max(pulse(phase, 1800, 125), pulse(phase, 6230, 110),
      pulse(phase, 6490, 105), pulse(phase, 9310, 120), pulse(phase, 15100, 140)) : 0;
    const glanceX = moving ? pose.scan * glance(t) : 0;
    const glanceY = moving ? pose.scan * (1.7 * pulse(t % 14500, 4100, 590) - 3 * pulse(t % 14500, 10800, 670)) : 0;
    const follow = moving ? pose.scan * glance(t + 14500 - 150) * .65 : 0;
    const errorAge = time - failed;
    const shake = errorAge < 600 ? Math.sin(errorAge * tau / 205) * (1 - ease(errorAge / 600)) : 0;
    const jump = moving ? jumpAt(time, kind) : 0;
    return { x: 1.3 * slow + 3 * shake, y: -2 * wave + nod + pose.sink,
      angle: pose.tilt + pose.sway * slow + follow + 6 * shake,
      gazeX: pose.gazeX + glanceX, gazeY: pose.gazeY + glanceY + nod * .35,
      eyeHeight: (pose.eyeHeight + .28 * pulse(time - received, 260, 240)) * (1 - .89 * blink),
      turn: time - turned < 960 ? tau * ease((time - turned) / 960) : 0,
      jump, boost: pose.boost, lean: pose.lean };
  };
}
