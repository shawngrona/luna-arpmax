// ARPMAX: DOM wiring. Connects to LUNA, finds the ARPMAX track in the focused session and
// binds the macro knobs, the XY pad, Mutate, arming and the keyboard display to it. Every
// listener and gesture goes in `bindings`, cleared whenever the session or track changes.

const $ = (id) => document.getElementById(id);
const L = AddOnLogic;
let luna;
let session;
let mashup;
let midiIn;
let sendMidi;
let qwerty;
const bindings = new Luna.Bindings();       // the mashup track's knobs, pad and listeners
const sessionBindings = new Luna.Bindings(); // the focused session's listeners
// A DOM listener released with the group.
const listen = (el, type, fn) => {
  el.addEventListener(type, fn);
  bindings.add(() => el.removeEventListener(type, fn));
};
const status = (text) => ($('status').textContent = text);

// ---- macros ---------------------------------------------------------------------------

const pos = {};              // macro id -> position 0..1, as drawn
const dragging = new Set();  // macro ids under a pointer: they do not follow LUNA mid-drag
const pendingWrite = {};     // macro id -> position waiting for the next animation frame

function readPositions() {
  for (const m of L.MACROS) {
    if (!dragging.has(m.id)) pos[m.id] = L.macroPosition(m, L.control(mashup, m.targets[0]).normalized.value);
  }
}

function paintMacros() {
  for (const m of L.MACROS) {
    const el = document.querySelector(`.knob[data-id="${m.id}"]`);
    el.style.setProperty('--v', pos[m.id]);
    el.querySelector('.val').textContent = Math.round(pos[m.id] * 100);
    el.setAttribute('aria-valuenow', Math.round(pos[m.id] * 100));
  }
  const pad = $('pad');
  pad.style.setProperty('--x', pos.shatter);
  pad.style.setProperty('--y', pos.melt);
}

// One write burst per macro per frame, so a fast drag does not flood LUNA.
function writeMacro(id, m) {
  pos[id] = m;
  paintMacros();
  const first = pendingWrite[id] === undefined;
  pendingWrite[id] = m;
  if (!first) return;
  requestAnimationFrame(() => {
    const v = pendingWrite[id];
    delete pendingWrite[id];
    if (mashup) L.applyWrites(L.macroWrites(mashup, L.macro(id), v)).catch((e) => status(e.message));
  });
}

function bindKnob(el, macro) {
  const controls = L.macroControls(mashup, macro);
  let startY = 0;
  let startV = 0;
  const gesture = Luna.bindGesture(el, controls, {
    capture: true,
    bindings,
    onBegin: (e) => {
      dragging.add(macro.id);
      startY = e.clientY;
      startV = pos[macro.id];
      el.classList.add('active');
    },
    onEnd: () => {
      dragging.delete(macro.id);
      el.classList.remove('active');
      readPositions();
      paintMacros();
    },
  });
  listen(el, 'pointermove', (e) => {
    if (!gesture.active) return;
    const fine = e.shiftKey ? 0.25 : 1;
    writeMacro(macro.id, Math.min(1, Math.max(0, startV + ((startY - e.clientY) / 180) * fine)));
  });
  // Keyboard: arrows nudge as one-shot writes (each one undo step via touch-bracketed sets).
  listen(el, 'keydown', (e) => {
    const step = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    writeMacro(macro.id, Math.min(1, Math.max(0, pos[macro.id] + step)));
  });
}

function bindPad() {
  const pad = $('pad');
  const x = L.macro('shatter');
  const y = L.macro('melt');
  const controls = [...L.macroControls(mashup, x), ...L.macroControls(mashup, y)];
  const move = (e) => {
    const r = pad.getBoundingClientRect();
    writeMacro('shatter', Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    writeMacro('melt', Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)));
  };
  const gesture = Luna.bindGesture(pad, controls, {
    capture: true,
    bindings,
    onBegin: (e) => {
      dragging.add('shatter');
      dragging.add('melt');
      pad.classList.add('active');
      move(e);
    },
    onEnd: () => {
      dragging.delete('shatter');
      dragging.delete('melt');
      pad.classList.remove('active');
      readPositions();
      paintMacros();
    },
  });
  listen(pad, 'pointermove', (e) => gesture.active && move(e));
}

// ---- keyboard -------------------------------------------------------------------------

const held = new Map(); // note -> velocity

function buildKeys() {
  const root = $('keys');
  root.innerHTML = '';
  // Four octaves from C2, wide enough for a 49-key controller's middle.
  for (let n = 36; n < 36 + 49; n++) {
    const k = document.createElement('div');
    k.className = [1, 3, 6, 8, 10].includes(n % 12) ? 'k black' : 'k';
    k.dataset.n = n;
    root.appendChild(k);
  }
}

function paintKey(note) {
  const k = document.querySelector(`.k[data-n="${note}"]`);
  if (!k) return;
  const v = held.get(note);
  k.classList.toggle('on', v !== undefined);
  k.style.setProperty('--vel', v === undefined ? 0 : v / 127);
}

function paintDevices() {
  const kb = L.keyboards(luna.midiDevices);
  $('devices').textContent = kb.length
    ? `MIDI in: ${kb.map((d) => d.name.value).join(', ')}`
    : 'No MIDI keyboard found. Plug one in (it appears here by itself), or use Computer keys.';
  $('devices').classList.toggle('warn', kb.length === 0);
}

function paintArm() {
  const on = mashup?.track.recordEnabled.value === true;
  $('arm').classList.toggle('on', on);
  $('arm').textContent = on ? 'MIDI keyboard: armed' : 'MIDI keyboard: arm track';
}

// ---- session ---------------------------------------------------------------------------

function showPanel(found) {
  $('panel').hidden = !found;
  $('empty').hidden = !!found;
}

async function bindMashup() {
  if (!session) return;
  const found = await L.findMashup(session);
  if (bindings.busy) {
    void bindings.whenIdle(bindMashup);
    return;
  }
  bindings.clear();
  mashup = found;
  showPanel(!!mashup);
  if (!mashup) {
    status(`${session.name.value ?? 'Session'}: no ARPMAX track yet`);
    return;
  }
  status(`${session.name.value ?? 'Session'} / ${mashup.track.name.value}`);

  readPositions();
  paintMacros();
  for (const m of L.MACROS) {
    bindKnob(document.querySelector(`.knob[data-id="${m.id}"]`), m);
    // Follow LUNA: the lead parameter moves when someone turns it in the plugin window.
    bindings.on(L.control(mashup, m.targets[0]).normalized, () => {
      readPositions();
      paintMacros();
    });
  }
  bindPad();

  paintArm();
  bindings.on(mashup.track.recordEnabled, paintArm);
  bindings.on(mashup.track.name, () => status(`${session.name.value ?? 'Session'} / ${mashup.track.name.value}`));
  // If the track or either plugin goes away, look again.
  for (const node of [mashup.track, mashup.synth, mashup.arp]) bindings.add(node.onDispose(() => void bindings.whenIdle(bindMashup)));
  bindings.on(mashup.synth.pluginId, () => void bindings.whenIdle(bindMashup));
  bindings.on(mashup.arp.pluginId, () => void bindings.whenIdle(bindMashup));
}

async function bindSession() {
  sessionBindings.clear();
  bindings.clear();
  session = luna.sessions.current();
  if (!session) {
    mashup = null;
    $('panel').hidden = true;
    $('empty').hidden = true;
    status('no session open');
    return;
  }
  await session.ready();
  await bindMashup();
  // A track added or removed elsewhere (or undo of the create) re-checks.
  sessionBindings.add(session.tracks.onChange(() => void bindings.whenIdle(bindMashup)));
}

function wireStatic() {
  $('create').onclick = async () => {
    $('create').disabled = true;
    status('creating ARPMAX track...');
    try {
      await L.createMashup(session);
      await bindMashup();
    } catch (e) {
      status(`could not create the track: ${e.message}`);
    } finally {
      $('create').disabled = false;
    }
  };

  $('mutate').onclick = async () => {
    if (!mashup) return;
    $('mutate').classList.add('spin');
    try {
      Object.assign(pos, await L.mutate(session, mashup));
      paintMacros();
    } catch (e) {
      status(`mutate failed: ${e.message}`);
    } finally {
      setTimeout(() => $('mutate').classList.remove('spin'), 350);
    }
  };

  $('arm').onclick = () => mashup?.track.recordEnabled.set(!(mashup.track.recordEnabled.value === true));
  $('open-synth').onclick = () => mashup?.synth.openEditor?.();
  $('open-arp').onclick = () => mashup?.arp.openEditor?.();

  // Computer keys: A-; plays notes, W-P sharps, Z/X octave, C/V velocity. On by default: inside
  // LUNA every key the page does not claim runs LUNA's own shortcut instead (fact 81).
  const qk = $('qwerty');
  try {
    qk.checked = localStorage.getItem('com.uaudio.arpmax.qwerty') !== 'off';
  } catch {
    qk.checked = true;
  }
  const paintQwerty = () => {
    $('qwerty-help').hidden = !qk.checked;
    // Keys only reach the window that has focus; say so when it does not.
    $('focus-hint').hidden = !qk.checked || document.hasFocus();
  };
  qk.onchange = () => {
    if (!qk.checked) releaseQwerty();
    try {
      localStorage.setItem('com.uaudio.arpmax.qwerty', qk.checked ? 'on' : 'off');
    } catch {}
    paintQwerty();
  };
  paintQwerty();
  window.addEventListener('focus', paintQwerty);
  window.addEventListener('blur', () => {
    releaseQwerty();
    paintQwerty();
  });

  // Light the on-screen keys for computer-key notes too (MidiInput never hears what we send).
  const qwertyHeld = new Map(); // key -> note
  function releaseQwerty() {
    qwerty?.releaseAll();
    for (const n of qwertyHeld.values()) {
      held.delete(n);
      paintKey(n);
    }
    qwertyHeld.clear();
  }
  document.addEventListener('keydown', (e) => {
    if (!qk.checked || !mashup || !qwerty || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const note = QWERTY_OFFSETS[k] === undefined ? undefined : qwerty.octave.value * 12 + QWERTY_OFFSETS[k];
    if (!qwerty.handleKeyDown(e, session.uid, mashup.track.id)) return;
    $('oct').textContent = qwerty.octave.value;
    if (note !== undefined && !e.repeat) {
      qwertyHeld.set(k, note);
      held.set(note, qwerty.velocity.value);
      paintKey(note);
    }
  });
  document.addEventListener('keyup', (e) => {
    if (!qk.checked || !qwerty) return;
    qwerty.handleKeyUp(e);
    const k = e.key.toLowerCase();
    const note = qwertyHeld.get(k);
    if (note !== undefined) {
      qwertyHeld.delete(k);
      held.delete(note);
      paintKey(note);
    }
  });
}

// QwertyMidi's layout: A is C in the current octave.
const QWERTY_OFFSETS = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16 };

async function connect() {
  for (;;) {
    try {
      luna = await Luna.connect();
      break;
    } catch (e) {
      status(e instanceof Luna.NotRunning ? 'waiting for LUNA...' : e.message);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  Luna.bindShortcuts(luna);
  sendMidi = new Luna.SendMidi(luna);
  qwerty = new Luna.QwertyMidi(sendMidi);
  midiIn = new Luna.MidiInput(luna);

  // Light the on-screen keys from every MIDI keyboard LUNA sees, plugged in now or later.
  await luna.midiDevices.load();
  luna.midiDevices.watch();
  paintDevices();
  luna.midiDevices.onChange(paintDevices);
  midiIn.onNote('all', (note, velocity, on) => {
    if (on) held.set(note, velocity);
    else held.delete(note);
    paintKey(note);
  });

  await luna.sessions.ready();
  luna.sessions.focused.onChange(bindSession);
  luna.sessions.items.onChange(bindSession);
  luna.status.onChange(() => {
    if (luna.status.value === 'disconnected') status('reconnecting...');
  });
  await bindSession();
}

// No text selection or native drag anywhere: this is an instrument panel, not a document.
document.addEventListener('selectstart', (e) => e.preventDefault());
document.addEventListener('dragstart', (e) => e.preventDefault());

buildKeys();
wireStatic();
connect();
