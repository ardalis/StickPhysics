// Replay mode (#29), headless: enter, advance at the time scale, seek, and back to live.
import { afterEach, describe, expect, it } from 'vitest';
import { quatFromAxisAngle, vec3 } from '../sim/math';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { PoseRecorder } from '../sim/pose-recorder';
import { SimController } from '../sim/sim-controller';
import { createStick } from '../sim/stick-body';
import { DEFAULT_STICK } from '../sim/stick-definition';
import { stepFor } from '../sim/testing/helpers';
import { PhysicsWorld } from '../sim/world';
import { ReplaySession, type ReplayExitReason } from './replay';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function setup(seconds = 0.5) {
  const world = new PhysicsWorld({ gravity: vec3(0, -981, 0) });
  const stick = createStick(world, DEFAULT_STICK, {
    position: vec3(0, 30, 0),
    rotation: quatFromAxisAngle(vec3(0, 0, 1), 0.3),
  });
  const sim = new SimController(world, { countContacts: false });
  const recorder = new PoseRecorder(world, { sticks: [stick] });
  let pressVersion = 0;
  const session = new ReplaySession({
    recorder,
    playback: sim,
    liveKey: () => `${world.frameCount}:${pressVersion}`,
  });
  const exits: (ReplayExitReason | undefined)[] = [];
  session.onChange((state, reason) => {
    if (!state.active) exits.push(reason);
  });
  cleanups.push(() => {
    session.dispose();
    recorder.dispose();
    sim.dispose();
    world.dispose();
  });
  stepFor(world, seconds);
  const source = session.stickSource(stick, 0);
  const poses = new Float64Array(stick.segmentCount * SEGMENT_POSE_STRIDE);
  const live = new Float64Array(poses.length);
  return {
    world,
    stick,
    sim,
    recorder,
    session,
    source,
    poses,
    live,
    exits,
    removePressPoint: () => pressVersion++,
  };
}

describe('ReplaySession', () => {
  it('needs something recorded', () => {
    const { session } = setup(0);
    expect(session.canReplay).toBe(false);
    expect(session.enter()).toBe(false);
    expect(session.active).toBe(false);
  });

  it('pauses the live sim, starts at the oldest frame, and draws recorded poses', () => {
    const { world, sim, session, source, poses, live, stick } = setup();
    expect(sim.playing).toBe(true);
    const frame = world.frameCount;
    expect(session.enter()).toBe(true);
    expect(sim.playing).toBe(false);
    expect(session.state.time).toBeCloseTo(session.state.startTime, 12);
    source.readSegmentPoses(poses);
    stick.readSegmentPoses(live);
    // The stick has fallen since the first recorded frame: replay draws it higher up.
    expect(poses[1]! - live[1]!).toBeGreaterThan(1);
    expect(world.frameCount).toBe(frame); // physics untouched
    expect(source.live).toBe(stick);
  });

  it('advances at the time scale, holds at the end, and replays from the start', () => {
    const { sim, session } = setup();
    sim.timeScale = 0.1;
    session.enter();
    const start = session.state.time;
    session.update(1);
    expect(session.state.time - start).toBeCloseTo(0.1, 9);
    expect(session.renderKey).toContain('replay:');
    session.update(100);
    expect(session.state.time).toBe(session.state.endTime);
    expect(session.state.playing).toBe(false);
    expect(session.togglePlaying()).toBe(true);
    expect(session.state.time).toBe(session.state.startTime);
  });

  it('seeks within the recording and pauses there', () => {
    const { session } = setup();
    session.enter();
    const { startTime, endTime } = session.state;
    session.seek((startTime + endTime) / 2);
    expect(session.state.time).toBeCloseTo((startTime + endTime) / 2, 12);
    expect(session.state.playing).toBe(false);
    session.seek(-10);
    expect(session.state.time).toBe(startTime);
    session.seek(1e9);
    expect(session.state.time).toBe(endTime);
  });

  it('exits back to the live poses and the play state from before', () => {
    const { sim, session, source, poses, live, stick, exits } = setup();
    session.enter();
    session.exit();
    expect(session.active).toBe(false);
    expect(sim.playing).toBe(true);
    expect(session.renderKey).toBe('');
    source.readSegmentPoses(poses);
    stick.readSegmentPoses(live);
    expect(Array.from(poses)).toEqual(Array.from(live));
    expect(exits).toEqual(['user']);

    sim.pause();
    session.enter();
    session.exit();
    expect(sim.playing).toBe(false);
  });

  it.each([
    ['Play', (s: ReturnType<typeof setup>) => s.sim.play()],
    ['Step', (s: ReturnType<typeof setup>) => s.sim.stepOnce()],
    ['a press point removed', (s: ReturnType<typeof setup>) => s.removePressPoint()],
  ])('ends by itself when the live sim moves on (%s)', (_name, act) => {
    const s = setup();
    s.session.enter();
    act(s);
    s.session.update(1 / 60);
    expect(s.session.active).toBe(false);
    expect(s.exits).toEqual(['live-moved']);
  });

  it('ends when the recording is cleared (Reset)', () => {
    const s = setup();
    s.session.enter();
    s.sim.reset();
    s.session.update(1 / 60);
    expect(s.session.active).toBe(false);
    expect(s.exits).toEqual(['recording-cleared']);
  });

  it('ends when the scene goes away', () => {
    const s = setup();
    s.session.enter();
    s.session.dispose();
    expect(s.exits).toEqual(['scene-changed']);
    expect(s.session.canReplay).toBe(false);
  });
});
