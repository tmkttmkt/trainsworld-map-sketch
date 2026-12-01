const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computePlanFingerprint, fingerprintsMatch } = require('./plan.js');

function fingerprint(readFrame) {
  return computePlanFingerprint({
    tw: { frame: readFrame },
    strokes: [{ id: 'stroke-1', colour: '#ff5349', geometry: [[139, 35], [139.01, 35]] }],
    strokeIds: ['stroke-1'],
    config: { kind: 'regular', design: 100, ramp: true }
  });
}

function makeFrame() {
  return { kind: 'local', lon: 139, lat: 35 };
}

test('fresh frame objects with identical values allow the preview fingerprint to match', () => {
  const preview = fingerprint(makeFrame);
  const commit = fingerprint(makeFrame);
  assert.notStrictEqual(preview.frame, commit.frame);
  assert.deepEqual(fingerprintsMatch(preview, commit), { match: true, diffs: [] });
});

const changes = { kind: 'global', lon: 140, lat: 36 };
for (const [key, value] of Object.entries(changes)) {
  test(`a changed frame ${key} requires a new preview`, () => {
    const preview = fingerprint(makeFrame);
    const commit = fingerprint(() => ({ ...makeFrame(), [key]: value }));
    assert.deepEqual(fingerprintsMatch(preview, commit), { match: false, diffs: ['frame'] });
  });

  test(`mutating the source frame ${key} cannot change the preview snapshot`, () => {
    const frame = makeFrame();
    const preview = fingerprint(() => frame);
    frame[key] = value;
    assert.deepEqual(preview.frame, makeFrame());
    const commit = fingerprint(() => frame);
    assert.deepEqual(fingerprintsMatch(preview, commit), { match: false, diffs: ['frame'] });
  });
}

test('scalar frames retain equality and change detection', () => {
  const preview = fingerprint(() => 100);
  assert.deepEqual(fingerprintsMatch(preview, fingerprint(() => 100)), { match: true, diffs: [] });
  assert.deepEqual(fingerprintsMatch(preview, fingerprint(() => 101)), { match: false, diffs: ['frame'] });
  assert.deepEqual(fingerprintsMatch(preview, fingerprint(() => '100')), { match: false, diffs: ['frame'] });
});

test('absent and object frames remain distinguishable', () => {
  const absent = fingerprint(() => null);
  assert.deepEqual(fingerprintsMatch(absent, fingerprint(() => null)), { match: true, diffs: [] });
  assert.deepEqual(fingerprintsMatch(absent, fingerprint(makeFrame)), { match: false, diffs: ['frame'] });
  assert.deepEqual(fingerprintsMatch(fingerprint(makeFrame), absent), { match: false, diffs: ['frame'] });
});
