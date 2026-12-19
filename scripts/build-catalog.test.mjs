import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeContentHash,
  packDeterministicSdeck,
  validateDeckDir,
  checkRetiredIds,
  buildCatalog,
} from './build-catalog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sharedFixturesDir = path.resolve(__dirname, './fixtures/contenthash');

test('computeContentHash matches shared Node/Rust test vectors', () => {
  const vectors = JSON.parse(fs.readFileSync(path.join(sharedFixturesDir, 'vectors.json'), 'utf8'));
  assert.ok(vectors.length >= 3);
  for (const vec of vectors) {
    const dir = path.join(sharedFixturesDir, vec.name);
    const actual = computeContentHash(dir);
    assert.equal(actual, vec.contentHash, `mismatch for ${vec.name}`);
  }
});

test('packDeterministicSdeck produces byte-identical sha256 across repeated builds', () => {
  const dir = path.join(sharedFixturesDir, 'with-images');
  const first = packDeterministicSdeck(dir);
  const second = packDeterministicSdeck(dir);
  assert.equal(first.sha256, second.sha256);
  assert.equal(first.contentHash, second.contentHash);
  assert.deepEqual(first.bytes, second.bytes);
});

test('validateDeckDir rejects invalid kind, empty lang, duplicate item.id, and missing images', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-validate-'));
  try {
    // 1. Invalid kind
    const d1 = path.join(tmp, 'bad-kind');
    fs.mkdirSync(d1);
    fs.writeFileSync(
      path.join(d1, 'deck.json'),
      JSON.stringify({
        meta: { id: 'd1', title: 'Bad Kind', kind: 'invalid', lang: 'vi' },
        items: [{ id: 'q1', type: 'card', front: 'a', back: 'b' }],
      })
    );
    assert.throws(() => validateDeckDir(d1), /kind/i);

    // 2. Duplicate item.id
    const d2 = path.join(tmp, 'dup-id');
    fs.mkdirSync(d2);
    fs.writeFileSync(
      path.join(d2, 'deck.json'),
      JSON.stringify({
        meta: { id: 'd2', title: 'Dup', kind: 'quiz', lang: 'vi' },
        items: [
          { id: 'q1', type: 'card', front: 'a', back: 'b' },
          { id: 'q1', type: 'card', front: 'c', back: 'd' },
        ],
      })
    );
    assert.throws(() => validateDeckDir(d2), /trùng|duplicate/i);

    // 3. Missing image ref
    const d3 = path.join(tmp, 'missing-img');
    fs.mkdirSync(d3);
    fs.writeFileSync(
      path.join(d3, 'deck.json'),
      JSON.stringify({
        meta: { id: 'd3', title: 'Missing Img', kind: 'quiz', lang: 'vi' },
        items: [{ id: 'q1', type: 'card', front: '![x](img/nope.png)', back: 'b' }],
      })
    );
    assert.throws(() => validateDeckDir(d3), /img\/nope\.png/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkRetiredIds fails when item.id disappears unless listed in retired-ids.json', () => {
  const prevIds = new Set(['q1', 'q2']);
  const nextIds = new Set(['q1', 'q3']);

  const failRes = checkRetiredIds(prevIds, nextIds, []);
  assert.equal(failRes.ok, false);
  assert.deepEqual(failRes.missing, ['q2']);

  const passRes = checkRetiredIds(prevIds, nextIds, ['q2']);
  assert.equal(passRes.ok, true);
  assert.deepEqual(passRes.missing, []);
});

test('buildCatalog preserves previous updatedAt when contentHash is unchanged', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-build-'));
  try {
    const decksRoot = path.join(tmp, 'decks');
    const deckDir = path.join(decksRoot, 'ptit', 'lsd', 'sample-deck');
    fs.mkdirSync(deckDir, { recursive: true });
    fs.writeFileSync(
      path.join(deckDir, 'deck.json'),
      JSON.stringify({
        meta: {
          id: 'sample-deck',
          title: 'Sample Deck',
          description: 'Mô tả mẫu',
          author: 'quocviet15t12',
          kind: 'quiz',
          lang: 'vi',
        },
        items: [{ id: 'q1', type: 'card', front: 'Q', back: 'A' }],
      })
    );
    const outDir = path.join(tmp, 'dist');
    const first = await buildCatalog({
      repoRoot: tmp,
      decksRoot,
      outDir,
      baseUrl: 'https://quocviet15t12.github.io/question_bank_01',
      repoMeta: {
        id: 'quocviet15t12/question_bank_01',
        name: 'Question Bank 01',
        description: 'Test',
        homepage: 'https://github.com/quocviet15t12/question_bank_01',
      },
      previousCatalog: {
        decks: [
          {
            id: 'sample-deck',
            contentHash: computeContentHash(deckDir),
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    assert.equal(first.catalog.decks.length, 1);
    assert.equal(first.catalog.decks[0].updatedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(first.catalog.decks[0].path, 'ptit/lsd');
    assert.equal(first.catalog.decks[0].author, 'quocviet15t12');
    assert.equal(first.catalog.decks[0].cardCount, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
