// Exercises actual app.js and core.js with test-only API, image, and storage substitutes.
// Browser layout still requires the separate Playwright suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const directory = fileURLToPath(new URL('..', import.meta.url));
const SCORE_KEY = 'inat-field-practice:v1:6930,6987';
const TAXA = {
  Mallard: { id: 6930, name: 'Anas platyrhynchos', preferred_common_name: 'Mallard', rank: 'species', ancestor_ids: [48460, 1, 3, 6930] },
  'Grey Duck': { id: 6987, name: 'Anas superciliosa', preferred_common_name: 'Grey Duck', rank: 'species', ancestor_ids: [48460, 1, 3, 6987] },
  Subspecies: { id: 121720, name: 'Anas superciliosa superciliosa', rank: 'subspecies', ancestor_ids: [48460, 1, 3, 6987, 121720] },
  Hybrid: { id: 410743, name: 'Anas superciliosa × platyrhynchos', preferred_common_name: 'Grey Duck × Mallard', rank: 'hybrid', ancestor_ids: [48460, 1, 3, 410743] },
};
let html;
let app;
let core;
test.before(async () => {
  const sources = await Promise.all(['index.html', 'app.js', 'core.js'].map(name => fs.readFile(path.join(directory, name), 'utf8')));
  [html, app] = sources;
  core = await import(`data:text/javascript;base64,${Buffer.from(sources[2]).toString('base64')}`);
});

function observations(id) {
  const taxon = Object.values(TAXA).find(item => item.id === id);
  return Array.from({ length: 20 }, (_, index) => ({
    id: id * 100 + index, taxon, community_taxon_id: id, quality_grade: 'research',
    photos: [{ id: id * 1000 + index, license_code: 'cc-by', attribution: '(c) Fixture photographer, some rights reserved (CC BY)', url: `https://inaturalist-open-data.s3.amazonaws.com/photos/${id * 1000 + index}/square.jpeg` }],
  }));
}

async function until(predicate, message = 'condition was not reached') {
  const timeout = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > timeout) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

function fixture(t, options = {}) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, { url: 'http://localhost/inaturalist/', runScripts: 'outside-only', virtualConsole: console });
  const window = dom.window;
  t.after(() => window.close());
  const store = options.store || new Map();
  const mock = { apiFailure: false, imageFailure: false, requests: [], hold: null };
  Object.defineProperty(window, 'localStorage', {
    get() {
      if (options.unavailable) throw new window.DOMException('Storage unavailable', 'SecurityError');
      return {
        getItem: key => store.has(key) ? store.get(key) : null,
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key),
      };
    },
  });
  // Speed up the API's deliberate queue delays; preserve timeout ordering.
  const setTimer = window.setTimeout.bind(window);
  window.setTimeout = (callback, ms, ...args) => setTimer(callback, ms < 2000 ? Math.min(ms, 5) : 1000, ...args);
  window.Math.random = () => 0.1;
  window.fetch = async (value, { signal } = {}) => {
    const url = new URL(value);
    mock.requests.push(url);
    if (url.pathname.endsWith('/taxa/autocomplete')) {
      const taxon = TAXA[url.searchParams.get('q')];
      return { ok: true, status: 200, json: async () => ({ results: taxon ? [taxon] : [] }) };
    }
    if (mock.hold) await mock.hold(signal);
    if (signal?.aborted) throw new window.DOMException('Cancelled', 'AbortError');
    if (mock.apiFailure) return { ok: false, status: 500 };
    return { ok: true, status: 200, json: async () => ({ results: observations(Number(url.searchParams.get('taxon_id'))) }) };
  };
  window.Image = class {
    set src(value) {
      this.value = value;
      if (value) window.setTimeout(() => {
        if (this.value !== value) return;
        if (mock.imageFailure) this.onerror?.(); else this.onload?.();
      }, 0);
    }
    get src() { return this.value; }
  };
  window.__trainerCore = core;
  const executable = app.replace(/^import\s*\{([\s\S]*?)\}\s*from '\.\/core\.js';/, 'const {$1} = window.__trainerCore;');
  assert.notEqual(executable, app, 'the actual app import must be bound without changing its implementation');
  window.eval(executable);
  const $ = id => window.document.getElementById(id);
  return { dom, window, $, store, errors, mock };
}

async function search(f, query) {
  f.$('taxon-search').value = query;
  f.$('search-form').dispatchEvent(new f.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => f.$('search-results').children.length > 0, 'search did not return a fixture taxon');
}

async function select(f, query) {
  await search(f, query);
  f.$('search-results').firstElementChild.click();
}

async function pair(f) { await select(f, 'Mallard'); await select(f, 'Grey Duck'); }
async function ready(f) {
  await until(() => f.$('answer-buttons').children.length >= 2 && [...f.$('answer-buttons').children].every(button => !button.disabled), `photo never became ready: ${f.$('game-status').textContent}`);
  assert.equal(f.$('quiz-photo').hidden, false);
}
async function start(f) { f.$('start-game').click(); await ready(f); }
async function next(f) { f.$('next-photo').click(); await ready(f); }
function choose(f, id) { f.window.document.querySelector(`[data-taxon-id="${id}"]`).click(); }
function counts(f, correct, wrong, streak) {
  assert.equal(f.$('total-correct').textContent, String(correct));
  assert.equal(f.$('total-wrong').textContent, String(wrong));
  assert.equal(f.$('streak-count').textContent, String(streak));
}

test('selection requires two nonoverlapping taxa and setup shows records for its selected set', async t => {
  const store = new Map([[SCORE_KEY, JSON.stringify([{ score: 4, date: '2027-01-01T00:00:00Z' }])]]);
  const f = fixture(t, { store });
  assert.equal(f.$('start-game').disabled, true);
  await select(f, 'Grey Duck');
  assert.equal(f.$('start-game').disabled, true);
  await search(f, 'Subspecies');
  assert.equal(f.$('search-results').firstElementChild.disabled, true);
  assert.match(f.$('search-results').textContent, /Overlaps selection/);
  await select(f, 'Mallard');
  assert.equal(f.$('start-game').disabled, false);
  assert.equal(f.$('best-count').textContent, '4');
  f.window.document.querySelector('[aria-label="Remove Grey Duck"]').click();
  assert.equal(f.$('high-scores').children.length, 0);
  assert.deepEqual(f.errors, []);
});

test('correct answers score once, mistakes save a completed record, and skips do not affect totals', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  assert.equal(f.$('observation-link').closest('#feedback').hidden, true);
  assert.equal(f.$('quiz-photo').alt, 'Observation to identify');
  assert.match(f.$('photo-credit').textContent, /Fixture photographer.*CC BY/);
  assert.equal(f.$('photo-credit').children.length, 2);
  const correct = f.window.document.querySelector('[data-taxon-id="6930"]');
  correct.click(); correct.dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  counts(f, 1, 0, 1);
  assert.equal(f.$('high-scores').children.length, 0);
  await next(f); choose(f, 6987);
  counts(f, 1, 1, 0);
  assert.equal(f.$('high-scores').children.length, 1);
  assert.equal(f.$('best-count').textContent, '1');
  assert.equal(f.$('accuracy').textContent, '50%');
  assert.match(f.$('stats-chart').getAttribute('aria-label'), /1 correct and 1 incorrect/);
  assert.match(f.$('feedback-detail').textContent, /New personal high score/);
  await next(f);
  const previous = f.$('quiz-photo').src;
  f.$('skip-photo').click(); f.$('skip-photo').click();
  await ready(f);
  assert.notEqual(f.$('quiz-photo').src, previous);
  counts(f, 1, 1, 0);
  choose(f, 6930); counts(f, 2, 1, 1);
  assert.equal(f.mock.requests.filter(url => url.pathname.endsWith('/observations')).length, 2);
  assert.deepEqual(f.errors, []);
});

test('three or more selected creatures each receive examples and an answer button', async t => {
  const f = fixture(t);
  await pair(f); await select(f, 'Hybrid');
  assert.equal(f.$('selected-taxa').children.length, 3);
  f.$('start-game').click(); f.$('start-game').click();
  await ready(f);
  assert.equal(f.$('answer-buttons').children.length, 3);
  const requestedTaxa = f.mock.requests.filter(url => url.pathname.endsWith('/observations')).map(url => Number(url.searchParams.get('taxon_id')));
  assert.deepEqual(requestedTaxa, [6930, 6987, 410743], 'a double start does not launch duplicate batch loads');
  choose(f, 6930); counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('comparison changes retain session totals and reload restores only completed highs', async t => {
  const store = new Map();
  const f = fixture(t, { store });
  await pair(f); await start(f);
  choose(f, 6930); await next(f); choose(f, 6987);
  f.$('change-taxa').click(); counts(f, 1, 1, 0);
  f.window.document.querySelector('[aria-label="Remove Grey Duck"]').click();
  await select(f, 'Hybrid');
  assert.equal(f.$('high-scores').children.length, 0, 'setup scoreboard follows the newly chosen set');
  await start(f); counts(f, 1, 1, 0);
  choose(f, 6930); counts(f, 2, 1, 1);
  const reloaded = fixture(t, { store });
  await pair(reloaded); await start(reloaded); counts(reloaded, 0, 0, 0);
  assert.equal(reloaded.$('best-count').textContent, '1');
  assert.equal(reloaded.$('high-scores').children.length, 1);
  assert.deepEqual([...f.errors, ...reloaded.errors], []);
});

test('malformed storage is ignored and a fresh record repairs its value', async t => {
  const f = fixture(t, { store: new Map([[SCORE_KEY, '{broken JSON']]) });
  await pair(f); await start(f);
  assert.equal(f.$('best-count').textContent, '0');
  choose(f, 6930); await next(f); choose(f, 6987);
  assert.equal(JSON.parse(f.store.get(SCORE_KEY))[0].score, 1);
  assert.deepEqual(f.errors, []);
});

test('unavailable localStorage uses page memory and explains persistence limits', async t => {
  const f = fixture(t, { unavailable: true });
  await pair(f); await start(f);
  assert.match(f.$('storage-status').textContent, /storage is unavailable/);
  choose(f, 6930); await next(f); choose(f, 6987);
  assert.equal(f.$('best-count').textContent, '1');
  f.$('change-taxa').click(); await start(f);
  assert.equal(f.$('best-count').textContent, '1');
  assert.deepEqual(f.errors, []);
});

test('API failures and image failures change no score and support retry', async t => {
  const f = fixture(t);
  await pair(f);
  f.mock.apiFailure = true;
  f.$('start-game').click();
  await until(() => !f.$('setup-panel').hidden && f.$('search-status').textContent.includes('(500)'));
  counts(f, 0, 0, 0);
  f.mock.apiFailure = false;
  f.mock.imageFailure = true;
  f.$('start-game').click();
  await until(() => f.$('game-status').textContent.includes('Photo unavailable'));
  counts(f, 0, 0, 0);
  assert.equal(f.$('answer-buttons').firstElementChild.disabled, true);
  assert.equal(f.$('next-photo').textContent, 'Retry photo');
  f.mock.imageFailure = false;
  await next(f); counts(f, 0, 0, 0);
  assert.deepEqual(f.errors, []);
});

test('cancelled startup cannot overwrite a newer comparison or add results', async t => {
  const f = fixture(t);
  await pair(f);
  let release;
  let entered = false;
  f.mock.hold = () => new Promise(resolve => { entered = true; release = resolve; });
  f.$('start-game').click();
  await until(() => entered);
  f.$('change-taxa').click();
  assert.equal(f.$('setup-panel').hidden, false);
  f.mock.hold = null;
  release();
  await start(f); counts(f, 0, 0, 0);
  assert.equal(f.$('game-panel').hidden, false);
  assert.deepEqual(f.errors, []);
});
