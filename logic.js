// ARPMAX: logic that does not touch the DOM, so tests can exercise it without LUNA.
//
// The mashup is one instrument track: UA ARP (arpeggiator) in the MIDI effect slot feeding
// PolyMAX in the instrument slot. Each macro moves several parameters of both plugins at once,
// as normalized values (0..1). Discrete parameters are snapped to their nearest step.

const SYNTH_ID = 'uaudio_polymax';
const ARP_ID = 'uaudio_arpeggiator';
const TRACK_NAME = 'ARPMAX';

// A target moves linearly from `from` (macro at 0) to `to` (macro at 1). The first target of
// each macro is its lead: the knob reads its position back from that parameter, so it follows
// edits made in LUNA or in the plugin windows.
const MACROS = [
  {
    id: 'melt', label: 'Melt', hint: 'filter closes, resonance and glide rise, notes smear',
    targets: [
      { slot: 'synth', name: 'Filter Cutoff Freq', from: 0.95, to: 0.3 },
      { slot: 'synth', name: 'Filter Resonance', from: 0.05, to: 0.75 },
      { slot: 'synth', name: 'Glide Rate', from: 0, to: 0.55 },
      { slot: 'synth', name: 'Osc 2 Fine Tune', from: 0.5, to: 0.58 },
      { slot: 'synth', name: 'Osc 2 Volume', from: 0.2, to: 0.8 },
      { slot: 'synth', name: 'Amp Env Release', from: 0.06, to: 0.55 },
      { slot: 'arp', name: 'Gate Time', from: 0.35, to: 1 },
    ],
  },
  {
    id: 'shatter', label: 'Shatter', hint: 'arp speeds up, spans octaves, scrambles, notes turn to blips',
    targets: [
      { slot: 'arp', name: 'Rate', from: 9 / 21, to: 17 / 21 },        // 1/8 note -> 1/32 triplet
      { slot: 'arp', name: 'Octaves', from: 0, to: 1 },                 // 1 -> 5 octaves
      { slot: 'arp', name: 'Order', from: 0, to: 1 },                   // UP ... RANDOM
      { slot: 'arp', name: 'Swing', from: 0, to: 0.6 },
      { slot: 'synth', name: 'Amp Env Decay', from: 0.3, to: 0.08 },
      { slot: 'synth', name: 'Amp Env Sustain', from: 1, to: 0.15 },
      { slot: 'synth', name: 'Filter Env Amt', from: 0.5, to: 0.85 },
      { slot: 'synth', name: 'Noise Volume', from: 0, to: 0.25 },
    ],
  },
  {
    id: 'warp', label: 'Warp', hint: 'FM, hard sync and wobbling pitch',
    targets: [
      { slot: 'synth', name: 'Osc 1 FM Amount', from: 0, to: 0.8 },
      { slot: 'synth', name: 'Osc 2 Sync', from: 0, to: 0.7 },
      { slot: 'synth', name: 'Pitch Mod', from: 0.5, to: 0.62 },
      { slot: 'synth', name: 'Osc1 Shape Mod', from: 0.5, to: 0.85 },
      { slot: 'synth', name: 'LFO Rate', from: 0.5, to: 0.85 },
      { slot: 'synth', name: 'Filter LFO Amt', from: 0.5, to: 0.7 },
      { slot: 'synth', name: 'Osc 2 Coarse Tune', from: 0.25, to: 0.6458 },  // -12 -> +7 semitones
    ],
  },
  {
    id: 'space', label: 'Space', hint: 'reverb, modulation and stereo spread',
    targets: [
      { slot: 'synth', name: 'Space FX Amount', from: 0, to: 0.85 },
      { slot: 'synth', name: 'Space FX Param1', from: 0.33, to: 0.8 },
      { slot: 'synth', name: 'Mod FX Enable', from: 0, to: 1 },
      { slot: 'synth', name: 'Mod FX Depth', from: 0.4, to: 1 },
      { slot: 'synth', name: 'Voice Panning', from: 0.5, to: 1 },
      { slot: 'synth', name: 'Unison', from: 0, to: 0.6 },
    ],
  },
];

// Extra switches Mutate flips at random, as allowed step indexes.
const MUTATE_PICKS = [
  { slot: 'synth', name: 'Filter Mode', steps: 4, choices: [0, 0, 0, 1, 2] },          // mostly LP
  { slot: 'synth', name: 'LFO Shape', steps: 5, choices: [0, 1, 2, 3, 4] },
  { slot: 'synth', name: 'Mod FX Type', steps: 3, choices: [0, 1, 2] },
  { slot: 'synth', name: 'Pitch Mod Source', steps: 2, choices: [0, 1] },
  { slot: 'arp', name: 'Latch', steps: 2, choices: [0] },                                // never strand notes
];

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Snap a normalized value to a discrete control's steps (unchanged when continuous). */
function snap(control, v) {
  const steps = control.discrete?.value ? control.numSteps?.value : 0;
  return steps > 1 ? Math.round(v * (steps - 1)) / (steps - 1) : v;
}

const AddOnLogic = {
  SYNTH_ID, ARP_ID, TRACK_NAME, MACROS, MUTATE_PICKS,

  macro(id) {
    return MACROS.find((m) => m.id === id);
  },

  /** Normalized value of one target at macro position m (0..1). */
  targetValue(target, m) {
    return clamp01(target.from + (target.to - target.from) * clamp01(m));
  },

  /** Macro position (0..1) read back from its lead parameter's normalized value. */
  macroPosition(macro, leadNormalized) {
    const { from, to } = macro.targets[0];
    if (leadNormalized === undefined || leadNormalized === null || from === to) return 0;
    return clamp01((leadNormalized - from) / (to - from));
  },

  /**
   * The ARP and PolyMAX slots on a track, or null when it does not hold both.
   * `{ track, synth, arp }`, with each slot's controls loaded.
   */
  async mashupOn(track) {
    if (track.trackType.value !== 'instrument') return null;
    await track.effects.load();
    const synth = track.effects.items.find((e) => e.pluginId.value === SYNTH_ID);
    const arp = track.effects.items.find((e) => e.pluginId.value === ARP_ID);
    if (!synth || !arp) return null;
    await Promise.all([synth.controls.load(), arp.controls.load()]);
    return { track, synth, arp };
  },

  /** The session's mashup track: one named ARPMAX first, else any track with both plugins. */
  async findMashup(session) {
    const tracks = [...session.visibleTracks].sort((a, b) => (b.name.value === TRACK_NAME) - (a.name.value === TRACK_NAME));
    for (const t of tracks) {
      const found = await AddOnLogic.mashupOn(t);
      if (found) return found;
    }
    return null;
  },

  /** Make the ARPMAX track: a stereo instrument track with ARP feeding PolyMAX. */
  async createMashup(session) {
    const [track] = await session.newTrack({ name: TRACK_NAME, trackType: 'instrument', stemFormat: 'stereo', makeNameUnique: true });
    await track.insert(SYNTH_ID, 'instrument');
    await track.insert(ARP_ID, 'midi_0');
    return AddOnLogic.mashupOn(track);
  },

  /**
   * The Control a target names on a mashup. Targets use the names LUNA and the plugin show
   * (`Filter Cutoff Freq`); `controls.get()` takes the engine id (`filter_cutoff_freq`), so
   * look the name up among the slot's live parameters.
   */
  control(mashup, target) {
    const control = mashup[target.slot].params.find((p) => p.name.value === target.name);
    if (!control) throw new Error(`${target.slot === 'arp' ? 'ARP' : 'PolyMAX'} has no parameter "${target.name}"`);
    return control;
  },

  /** Every Control a macro moves, for touch-bracketing a drag. */
  macroControls(mashup, macro) {
    return macro.targets.map((t) => AddOnLogic.control(mashup, t));
  },

  /** Writes `[{ control, value }]` that put a macro at position m. */
  macroWrites(mashup, macro, m) {
    return macro.targets.map((t) => {
      const control = AddOnLogic.control(mashup, t);
      return { control, value: snap(control, AddOnLogic.targetValue(t, m)) };
    });
  },

  /** Apply writes, skipping any already at that value. Returns how many were sent. */
  async applyWrites(writes) {
    const pending = writes.filter(({ control, value }) => Math.abs((control.normalized.value ?? -1) - value) > 1e-4);
    await Promise.all(pending.map(({ control, value }) => control.normalized.set(value)));
    return pending.length;
  },

  /**
   * A random patch: every macro at a random position, plus a few switches. `rand` returns
   * 0..1 (Math.random by default; tests pass a seeded one). Returns the writes and positions.
   */
  mutation(mashup, rand = Math.random) {
    const positions = {};
    const writes = [];
    for (const macro of MACROS) {
      // Bias away from the extremes now and then so results stay playable.
      const m = rand() < 0.2 ? rand() * 0.3 : rand();
      positions[macro.id] = m;
      writes.push(...AddOnLogic.macroWrites(mashup, macro, m));
    }
    for (const pick of MUTATE_PICKS) {
      const control = AddOnLogic.control(mashup, pick);
      const idx = pick.choices[Math.floor(rand() * pick.choices.length) % pick.choices.length];
      writes.push({ control, value: idx / (pick.steps - 1) });
    }
    return { positions, writes };
  },

  /** Mutate the patch as one undo step. */
  async mutate(session, mashup, rand = Math.random) {
    const { positions, writes } = AddOnLogic.mutation(mashup, rand);
    await session.transaction('ARPMAX Mutate', () => AddOnLogic.applyWrites(writes));
    return positions;
  },

  /** Physical MIDI inputs LUNA sees (drops its All and None entries). */
  keyboards(midiDevices) {
    return midiDevices.items.filter((d) => d.isPhysical && d.inputPort);
  },
};

globalThis.AddOnLogic = AddOnLogic;
