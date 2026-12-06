const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createI18n, message, EN, STORAGE_KEY } = require('./i18n.js');

test('language follows the preferred browser locale and a saved explicit choice', () => {
  assert.equal(createI18n({ navigator: { languages: ['ja-JP', 'en'] } }).language, 'ja');
  assert.equal(createI18n({ navigator: { languages: ['en-GB', 'ja'] } }).language, 'en');
  assert.equal(createI18n({ navigator: { language: 'fr-FR' } }).language, 'en');
  assert.equal(createI18n({ navigator: { language: 'ja-JP' }, localStorage: { getItem: () => 'en' } }).language, 'en');
  assert.equal(createI18n({ navigator: { language: 'en-US' }, localStorage: { getItem: () => 'invalid' } }).language, 'en');
});

test('an explicit language change is saved and used in a new instance', () => {
  const values = new Map();
  const host = { navigator: { language: 'en-US' }, localStorage: {
    getItem: key => values.get(key), setItem: (key, value) => values.set(key, value)
  } };
  const i18n = createI18n(host);
  let changes = 0;
  const unsubscribe = i18n.subscribe(() => changes++);
  i18n.setLanguage('ja');
  assert.equal(values.get(STORAGE_KEY), 'ja');
  assert.equal(createI18n(host).language, 'ja');
  i18n.setLanguage('ja');
  i18n.setLanguage('unsupported');
  assert.equal(changes, 1);
  unsubscribe();
  i18n.setLanguage('en');
  assert.equal(changes, 1);
});

test('blocked browser storage does not prevent switching or displaying messages', () => {
  const host = { navigator: { language: 'en' }, get localStorage() { throw new Error('Storage blocked'); } };
  const i18n = createI18n(host);
  assert.equal(i18n.text('元に戻す'), 'Undo');
  assert.doesNotThrow(() => i18n.setLanguage('ja'));
  assert.equal(i18n.text('元に戻す'), '元に戻す');
});

test('stored preview and nested error messages resolve in the current language without recalculation', () => {
  const i18n = createI18n({ navigator: { language: 'en' } });
  for (const key of ['constructor', 'toString', '__proto__', '']) assert.equal(i18n.text(key), key);
  assert.equal(i18n.text(null), '');
  assert.equal(i18n.text(undefined), '');
  assert.equal(i18n.text(0), '0');
  const summary = message('{kind} / 長さ {length}m{deviation}', {
    kind: '通常鉄道', length: 150,
    deviation: message(' / 原画との最大ずれ {error}m（参考）', { error: '0.0' })
  });
  const error = message('プレビュー要求の送信に失敗した: {error}', { error: 'Offline <script>{count}</script>' });
  assert.equal(i18n.text(summary), 'Regular railway / Length 150 m / Max. sketch deviation 0.0 m (reference)');
  assert.match(i18n.text(error), /^Could not send the preview request: Offline <script>\{count\}<\/script>$/);
  i18n.setLanguage('ja');
  assert.equal(i18n.text(summary), '通常鉄道 / 長さ 150m / 原画との最大ずれ 0.0m（参考）');
  assert.match(i18n.text(error), /^プレビュー要求の送信に失敗した:/);
  assert.equal(i18n.text(['A', message('{count} 点', { count: 0 })]), 'A0 点');
});

test('all static UI and application-owned Japanese messages have English translations', () => {
  const check = key => assert.ok(Object.hasOwn(EN, key), `Missing English message: ${key}`);
  for (const file of ['sketch.js', 'ui.js', 'connection.js']) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    for (const match of source.matchAll(/(?:msg\(|i18n\.message\(|key:\s*|message:\s*)'([^']*[ぁ-んァ-ヶ一-龠][^']*)'/g)) check(match[1]);
    for (const match of source.matchAll(/data-i18n(?:-title)?="([^"]+)"/g)) check(match[1]);
  }
  for (const [ja, en] of Object.entries(EN)) {
    const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
    assert.deepEqual(placeholders(en), placeholders(ja), `Parameter mismatch: ${ja}`);
    assert.doesNotMatch(en, /[ぁ-んァ-ヶ一-龠]/);
  }
});
