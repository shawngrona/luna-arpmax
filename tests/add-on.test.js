// Runs without LUNA: `npm test`. Plugin slots are stood in by fake controls, since the macro
// maths and Mutate only read and write `normalized`. The live check (scripts/check-live.mjs)
// covers the real ARP and PolyMAX.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna;
await import('../logic.js');
const L = globalThis.AddOnLogic;

// A control with optional steps; set() records the value.
function fakeControl(name, steps = 0, value = 0) {
  return {
    name: { value: name },
    discrete: { value: steps > 1 },
    numSteps: { value: steps },
    normalized: { value, async set(v) { this.value = v; } },
  };
}
const STEPS = { Rate: 22, Order: 12, Octaves: 5, 'Mod FX Enable': 2, 'Filter Mode': 4, 'LFO Shape': 5, 'Mod FX Type': 3, 'Pitch Mod Source': 2, Latch: 2 };
function fakeMashup() {
  const names = (slot) => [...L.MACROS.flatMap((m) => m.targets), ...L.MUTATE_PICKS].filter((t) => t.slot === slot).map((t) => t.name);
  const slot = (id) => {
    const params = names(id).map((n) => fakeControl(n, STEPS[n] ?? 0));
    return { params, controls: { get: (n) => params.find((p) => p.name.value === n) } };
  };
  return { synth: slot('synth'), arp: slot('arp') };
}
function seeded(seed = 7) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

describe('ARPMAX macros', () => {
  it('moves every target between its ends', () => {
    for (const m of L.MACROS) for (const t of m.targets) {
      expect(L.targetValue(t, 0)).toBeCloseTo(t.from);
      expect(L.targetValue(t, 1)).toBeCloseTo(t.to);
    }
  });

  it('touches each parameter from one macro only', () => {
    const names = L.MACROS.flatMap((m) => m.targets.map((t) => `${t.slot}/${t.name}`));
    expect(new Set(names).size).toBe(names.length);
  });

  it('reads the macro position back from its lead parameter', () => {
    const melt = L.macro('melt');
    for (const m of [0, 0.25, 0.6, 1]) expect(L.macroPosition(melt, L.targetValue(melt.targets[0], m))).toBeCloseTo(m);
    expect(L.macroPosition(melt, undefined)).toBe(0);
  });

  it('snaps discrete parameters to their steps', () => {
    const mashup = fakeMashup();
    const writes = L.macroWrites(mashup, L.macro('shatter'), 0.5);
    const rate = writes.find((w) => w.control === mashup.arp.controls.get('Rate'));
    expect(rate.value * 21).toBeCloseTo(13);   // 1/32 dotted, halfway from 1/8 to 1/32T
    const octaves = writes.find((w) => w.control === mashup.arp.controls.get('Octaves'));
    expect(octaves.value * 4).toBeCloseTo(2);  // 3 octaves
  });

  it('applies a macro and skips values already in place', async () => {
    const mashup = fakeMashup();
    const space = L.macro('space');
    expect(await L.applyWrites(L.macroWrites(mashup, space, 1))).toBe(space.targets.length);
    expect(await L.applyWrites(L.macroWrites(mashup, space, 1))).toBe(0);
    expect(L.control(mashup, space.targets[2]).normalized.value).toBe(1);   // Mod FX on
  });
});

describe('Mutate', () => {
  it('sets every macro and switch, in one transaction, never latching the arp', async () => {
    const mashup = fakeMashup();
    const names = [];
    const session = { transaction: async (name, fn) => (names.push(name), fn()) };
    const positions = await L.mutate(session, mashup, seeded());
    expect(names).toEqual(['ARPMAX Mutate']);
    expect(Object.keys(positions)).toEqual(L.MACROS.map((m) => m.id));
    for (const m of L.MACROS) {
      expect(L.macroPosition(m, L.control(mashup, m.targets[0]).normalized.value)).toBeCloseTo(positions[m.id], 1);
    }
    expect(mashup.arp.controls.get('Latch').normalized.value).toBe(0);
  });

  it('stays in range across many rolls', () => {
    const rand = seeded(42);
    for (let i = 0; i < 200; i++) {
      const { writes } = L.mutation(fakeMashup(), rand);
      for (const w of writes) expect(w.value).toBeGreaterThanOrEqual(0), expect(w.value).toBeLessThanOrEqual(1);
    }
  });
});

describe('keyboards', () => {
  it('names a missing parameter', () => {
    expect(() => L.control(fakeMashup(), { slot: 'arp', name: 'Nope' })).toThrow('ARP has no parameter "Nope"');
  });

  it('lists physical MIDI inputs only', async () => {
    const devices = { items: [{ isPhysical: false, inputPort: {} }, { isPhysical: true, inputPort: {} }, { isPhysical: true, inputPort: null }] };
    expect(L.keyboards(devices)).toHaveLength(1);
  });
});
