// Invented data for tests: a catalogue in the shape of the real one, with made-up effects, numbers and ranges.
// Nothing here comes from the vendor's catalogue or from a pedal.

const range = (id, name, min, max, def, extra = {}) => ({ id, name, kind: 'range', min, max, step: 1, default: def, knob: null, sync: null, ...extra });
const toggle = (id, name, def = 0) => ({ id, name, kind: 'toggle', min: 0, max: 1, step: 1, default: def, knob: null, sync: null, options: ['Off', 'On'] });

/** Ten modules; every module has at least two effects so that an effect change can be tested. */
export const inventedCatalog = Object.freeze({
  format: 1,
  model: 'invented',
  modules: [
    { id: 0, name: 'NR', effects: [
      { id: 0x101, name: 'Hush', params: [range(0, 'Threshold', 0, 100, 20)] },
      { id: 0x102, name: 'Hush Two', params: [range(0, 'Threshold', 0, 100, 30), range(2, 'Release', 1, 50, 10)] },
    ] },
    { id: 1, name: 'FX1', effects: [
      { id: 0x201, name: 'Lift', params: [range(0, 'Gain', 0, 100, 25), range(1, 'Tone', 1, 99, 1)] },
      { id: 0x202, name: 'Squash', params: [range(0, 'Amount', 0, 100, 40), range(1, 'Level', 0, 100, 50), toggle(4, 'Bright')] },
      { id: 0x203, name: 'Wobble', params: [range(0, 'Depth', 0, 100, 35), range(1, 'Rate', 0.1, 10, 2.5, { step: 0.1, sync: 3 }), toggle(3, 'Sync')] },
    ] },
    { id: 2, name: 'DRV', effects: [
      { id: 0x301, name: 'Grit', params: [range(0, 'Drive', 0, 100, 50), range(1, 'Tone', 0, 100, 50), range(2, 'Level', 0, 100, 60)] },
      { id: 0x302, name: 'Fuzzball', params: [range(0, 'Fuzz', 0, 100, 70), range(2, 'Level', 0, 100, 45)] },
    ] },
    { id: 3, name: 'AMP', effects: [
      { id: 0x401, name: 'Clean Box', params: [range(0, 'Gain', 0, 100, 30), range(1, 'Bass', 0, 100, 50), range(2, 'Mid', 0, 100, 50), range(3, 'Treble', 0, 100, 50), range(4, 'Volume', 0, 100, 60)] },
      { id: 0x402, name: 'Loud Box', params: [range(0, 'Gain', 0, 100, 65), range(1, 'Bass', 0, 100, 45), range(2, 'Mid', 0, 100, 55), range(3, 'Treble', 0, 100, 60), range(4, 'Volume', 0, 100, 50), range(5, 'Presence', 0, 100, 40)] },
    ] },
    { id: 4, name: 'IR', effects: [
      { id: 0x501, name: 'Small Cab', params: [range(0, 'Level', -12, 12, 0)] },
      { id: 0x502, name: 'Tall Cab', params: [range(0, 'Level', -12, 12, 0), range(1, 'Low Cut', 20, 500, 20)] },
    ] },
    { id: 5, name: 'EQ', effects: [
      { id: 0x601, name: 'Three Band', params: [range(0, 'Low', -12, 12, 0), range(1, 'Mid', -12, 12, 0), range(2, 'High', -12, 12, 0)] },
      { id: 0x602, name: 'Tilt', params: [range(0, 'Tilt', -50, 50, 0, { centered: true })] },
    ] },
    { id: 6, name: 'FX2', effects: [
      { id: 0x701, name: 'Swirl', params: [range(0, 'Depth', 0, 100, 50), range(1, 'Rate', 0.1, 10, 1, { step: 0.1, sync: 2 }), toggle(2, 'Sync')] },
      { id: 0x702, name: 'Glint', params: [range(0, 'Mix', 0, 100, 30)] },
    ] },
    { id: 7, name: 'DLY', effects: [
      { id: 0x801, name: 'Echo One', params: [range(0, 'Mix', 0, 100, 20), range(1, 'Time', 20, 1000, 500, { sync: 3 }), range(2, 'Feedback', 0, 100, 30), toggle(3, 'Sync')] },
      { id: 0x802, name: 'Echo Two', params: [range(0, 'Mix', 0, 100, 25), range(1, 'Time', 20, 500, 250, { sync: 3 }), range(2, 'Feedback', 0, 100, 40), toggle(3, 'Sync'), { ...range(5, 'Mode', 0, 2, 0), kind: 'enum', options: ['A', 'B', 'C'] }] },
    ] },
    { id: 8, name: 'RVB', effects: [
      { id: 0x901, name: 'Hallway', params: [range(0, 'Mix', 0, 100, 25), range(2, 'Decay', 1, 100, 40), range(4, 'Tone', 0, 100, 50)] },
      { id: 0x902, name: 'Cave', params: [range(0, 'Mix', 0, 100, 35), range(2, 'Decay', 1, 100, 80), range(4, 'Tone', 0, 100, 30), range(6, 'Pre-delay', 0, 200, 20)] },
    ] },
    { id: 9, name: 'Clone', effects: [
      { id: 0xa01, name: 'Slot A', params: [range(0, 'Gain', 0, 100, 50), range(1, 'Volume', 0, 100, 50)] },
      { id: 0xa02, name: 'Slot B', params: [range(0, 'Gain', 0, 100, 50), range(1, 'Volume', 0, 100, 50)] },
    ] },
  ],
});

/** Module numbers used in tests, by name. */
export const M = Object.freeze({ NR: 0, FX1: 1, DRV: 2, AMP: 3, IR: 4, EQ: 5, FX2: 6, DLY: 7, RVB: 8, CLONE: 9 });
