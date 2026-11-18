// Live check against a running LUNA: `node scripts/check-live.mjs`. Needs the ARPMAX track.
// Moves a macro from one client and reads it from another, mutates, undoes once and checks
// the undo restored every parameter, then puts the patch back as it was.
import { Luna } from '@uaudio/luna-builder-sdk';
globalThis.Luna = Luna;
await import('../logic.js');
const L = globalThis.AddOnLogic;

const a = await Luna.connect();
const b = await Luna.connect();
const sa = await a.session(); await sa.ready();
const sb = await b.session(); await sb.ready();
const ma = await L.findMashup(sa);
const mb = await L.findMashup(sb);
if (!ma || !mb) throw new Error('no ARPMAX track in the open session');
console.log('found', ma.track.name.value, 'synth params', ma.synth.params.length, 'arp params', ma.arp.params.length);

const allTargets = [...L.MACROS.flatMap((m) => m.targets), ...L.MUTATE_PICKS];
for (const t of allTargets) if (L.control(ma, t).normalized.value === undefined) throw new Error(`missing parameter ${t.slot}/${t.name}`);
const snapshot = (m) => allTargets.map((t) => L.control(m, t).normalized.value);
const before = snapshot(ma);
const near = (x, y) => Math.abs(x - y) < 0.01;
const wait = (pred, what) => Luna.settle(pred, what, { timeoutMs: 5000 });

// 1. A macro drag from client A, as the page does it: touch, write, release.
const melt = L.macro('melt');
const ctrls = L.macroControls(ma, melt);
ctrls.forEach((c) => c.begin());
for (const v of [0.2, 0.45, 0.7]) await L.applyWrites(L.macroWrites(ma, melt, v));
ctrls.forEach((c) => c.end());
await wait(() => melt.targets.every((t) => near(L.control(mb, t).normalized.value, L.targetValue(t, 0.7))), 'client B sees Melt at 0.7');
console.log('ok  client B sees Melt 0.7:', melt.targets.map((t) => `${t.name}=${L.control(mb, t).display.value}`).join(', '));
// LUNA merges touched edits to one strip made within a few hundred ms (fact 85), so pause as
// a person would between gestures.
const pause = () => new Promise((r) => setTimeout(r, 1000));
await pause();
// One Undo takes the whole drag back; Redo puts it back.
await sa.undo();
await wait(() => melt.targets.every((t, i) => near(L.control(mb, t).normalized.value, before[i])), 'one Undo reverses the Melt drag');
console.log('ok  one Undo reversed the whole Melt drag');
await sa.redo();
await wait(() => melt.targets.every((t) => near(L.control(mb, t).normalized.value, L.targetValue(t, 0.7))), 'Redo restores the Melt drag');
await pause();

// 2. Mutate as one undo step.
const preMutate = snapshot(ma);
const positions = await L.mutate(sa, ma);
await wait(() => L.MACROS.every((m) => near(L.macroPosition(m, L.control(mb, m.targets[0]).normalized.value), positions[m.id]) || m.targets[0].name === 'Rate'), 'client B sees Mutate');
console.log('ok  mutate positions', Object.fromEntries(Object.entries(positions).map(([k, v]) => [k, v.toFixed(2)])));
await pause();
await sa.undo();
try {
  await wait(() => snapshot(mb).every((v, i) => near(v, preMutate[i])), 'one Undo restores every parameter');
} catch (e) {
  const now = snapshot(mb);
  console.log('NOT restored:', allTargets.flatMap((t, i) => (near(now[i], preMutate[i]) ? [] : [`${t.name} want ${preMutate[i].toFixed(3)} got ${now[i].toFixed(3)}`])).join('; '));
  throw e;
}
console.log('ok  one Undo restored all', allTargets.length, 'parameters');

// 3. Put the patch back the way it was before this check.
await sa.transaction('ARPMAX check: restore', () => L.applyWrites(allTargets.map((t, i) => ({ control: L.control(ma, t), value: before[i] }))));
await wait(() => snapshot(mb).every((v, i) => near(v, before[i])), 'patch restored');
console.log('ok  patch restored');
process.exit(0);
