const test = require('node:test');
const assert = require('node:assert/strict');
const gui = require('../../webdav-src/gui.js');

test('normalizePath handles encoding, prefixes and leading slash', () => {
  assert.equal(gui.normalizePath(''), '/');
  assert.equal(gui.normalizePath('a/b'), '/a/b');
  assert.equal(gui.normalizePath('/a%20b'), '/a b');
  assert.equal(gui.normalizePath('/%25E6%25B5%258B'), '/测');
  assert.equal(gui.normalizePath('/http://host:1900/foo/bar'), '/foo/bar');
  assert.equal(gui.normalizePath('/https://host/x'), '/x');
});

test('fullyDecodePath decodes multiple layers but tolerates malformed input', () => {
  assert.equal(gui.fullyDecodePath('%2525E6%2525B5%25258B'), '测');
  assert.equal(gui.fullyDecodePath('%E0%A4%A'), '%E0%A4%A');
});

test('stripUrlPrefix removes repeated full URL prefixes', () => {
  assert.equal(gui.stripUrlPrefix('/http://h/a'), '/a');
  assert.equal(gui.stripUrlPrefix('/https://h/a'), '/a');
  assert.equal(gui.stripUrlPrefix('/a'), '/a');
});

test('getMimeType maps common extensions and falls back', () => {
  assert.equal(gui.getMimeType('a.JPG'), 'image/jpeg');
  assert.equal(gui.getMimeType('a.mp4'), 'video/mp4');
  assert.equal(gui.getMimeType('a.json'), 'application/json');
  assert.equal(gui.getMimeType('a.unknown'), 'application/octet-stream');
});
