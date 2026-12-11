import { describe, it, expect } from 'vitest';
import { hyperlapse, speedForVideoLength, fmtDuration, DRONE_PRESETS } from '../src/hyperlapse';

describe('hyperlapse', () => {
  it('defaults: 900 m at 1.5 m/s, 1 photo / 2 s, 30 fps', () => {
    const r = hyperlapse({ routeLengthM: 900, speedMs: 1.5, intervalS: 2, fps: 30, ratedMin: 36 });
    expect(r.flightTimeS).toBe(600);
    expect(r.photos).toBe(301); // t = 0, 2, …, 600
    expect(r.videoS).toBeCloseTo(301 / 30, 9);
    expect(r.usableS).toBeCloseTo(36 * 60 * 0.7, 9);
    expect(r.status).toBe('ok');
  });
  it('adds transit and vertical overhead', () => {
    const r = hyperlapse({ routeLengthM: 300, speedMs: 1.5, intervalS: 2, fps: 30, ratedMin: 36, transitM: 800, verticalM: 120 });
    expect(r.overheadS).toBeCloseTo(800 / 8 + 120 / 3, 9);
    expect(r.totalS).toBeCloseTo(200 + 140, 9);
  });
  it('flags tight and over-budget flights', () => {
    // Mini 5 Pro standard: 36 min rated → 25.2 min usable, tight up to 30.6 min
    const tight = hyperlapse({ routeLengthM: 1.5 * 60 * 28, speedMs: 1.5, intervalS: 2, fps: 30, ratedMin: 36 });
    expect(tight.status).toBe('tight');
    const over = hyperlapse({ routeLengthM: 1.5 * 60 * 40, speedMs: 1.5, intervalS: 2, fps: 30, ratedMin: 36 });
    expect(over.status).toBe('over');
  });
  it('zero-length route makes no photos', () => {
    expect(hyperlapse({ routeLengthM: 0, speedMs: 1.5, intervalS: 2, fps: 30, ratedMin: 36 }).photos).toBe(0);
  });
  it('speedForVideoLength inverts the photo count', () => {
    const v = speedForVideoLength(1200, 2, 30, 10);
    const r = hyperlapse({ routeLengthM: 1200, speedMs: v, intervalS: 2, fps: 30, ratedMin: 36 });
    expect(r.videoS).toBeCloseTo(10, 1);
  });
  it('formats durations', () => {
    expect(fmtDuration(42)).toBe('42s');
    expect(fmtDuration(605)).toBe('10m 05s');
  });
  it('has the Mini 5 Pro standard battery preset under 250 g', () => {
    const p = DRONE_PRESETS.find((d) => d.id === 'mini5pro')!;
    expect(p.weightG).toBeLessThan(250);
    expect(p.ratedMin).toBe(36);
  });
});
