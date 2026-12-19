#!/usr/bin/env node
// scripts/build-catalog.mjs — Validate, đóng gói .sdeck deterministic, kiểm tra item.id và sinh catalog.json
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';

const VALID_KINDS = new Set(['quiz', 'vocab', 'qa']);
const DETERMINISTIC_MTIME = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));

function normalizePosix(raw) {
  let s = String(raw || '').replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  return s;
}

function collectCanonicalEntries(deckDir) {
  const entries = [];
  function walk(cur, relBase) {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (rel === 'img' || rel.startsWith('img/')) {
          walk(full, rel);
        }
      } else if (ent.isFile()) {
        if (rel === 'deck.json' || rel.startsWith('img/')) {
          entries.push([rel, fs.readFileSync(full)]);
        }
      }
    }
  }
  walk(deckDir, '');
  entries.sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')));
  return entries;
}

export function computeContentHashFromEntries(entries) {
  const normalized = [];
  for (const [rawPath, data] of entries) {
    const p = normalizePosix(rawPath);
    if (!p || p.endsWith('/')) continue;
    if (p !== 'deck.json' && !p.startsWith('img/')) continue;
    normalized.push([p, Buffer.isBuffer(data) ? data : Buffer.from(data)]);
  }
  normalized.sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')));

  const hash = crypto.createHash('sha256');
  for (const [p, buf] of normalized) {
    hash.update(Buffer.from(p, 'utf8'));
    hash.update(Buffer.from([0]));
    const lenBuf = Buffer.alloc(8);
    lenBuf.writeBigUInt64BE(BigInt(buf.length));
    hash.update(lenBuf);
    hash.update(buf);
  }
  return hash.digest('hex');
}

export function computeContentHash(deckDir) {
  return computeContentHashFromEntries(collectCanonicalEntries(deckDir));
}

function extractImageRefs(deckText) {
  const refs = new Set();
  const re = /(?:!\[[^\]]*\]\(|["'])((?:\.\/)?img\/[^)"'\s]+)(?:\)|["'])/g;
  let m;
  while ((m = re.exec(deckText)) !== null) {
    refs.add(m[1]);
  }
  return [...refs];
}

export function validateDeckDir(deckDir) {
  const deckJsonPath = path.join(deckDir, 'deck.json');
  if (!fs.existsSync(deckJsonPath)) {
    throw new Error(`${deckDir}: thiếu deck.json`);
  }
  const rawText = fs.readFileSync(deckJsonPath, 'utf8').replace(/^\uFEFF/, '');
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`${deckDir}: deck.json không phải JSON hợp lệ (${err.message})`);
  }

  const meta = parsed?.meta;
  if (!meta || typeof meta !== 'object') {
    throw new Error(`${deckDir}: thiếu trường meta`);
  }
  if (typeof meta.id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(meta.id.trim())) {
    throw new Error(`${deckDir}: meta.id không hợp lệ ("${meta.id ?? ''}")`);
  }
  if (typeof meta.title !== 'string' || !meta.title.trim()) {
    throw new Error(`${deckDir}: meta.title không được để trống`);
  }
  const kind = meta.kind ?? 'quiz';
  if (!VALID_KINDS.has(kind)) {
    throw new Error(`${deckDir}: meta.kind "${kind}" không hợp lệ (chỉ chấp nhận quiz | vocab | qa)`);
  }
  const rawLang = meta.lang;
  const langList = Array.isArray(rawLang)
    ? rawLang.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : typeof rawLang === 'string' && rawLang.trim()
      ? [rawLang.trim()]
      : [];
  if (langList.length === 0) {
    throw new Error(`${deckDir}: meta.lang không được để trống`);
  }

  const items = parsed?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`${deckDir}: items phải là mảng không rỗng`);
  }

  const itemIds = new Set();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it.id !== 'string' || !it.id.trim()) {
      throw new Error(`${deckDir}: item[${i}] thiếu id hợp lệ`);
    }
    if (itemIds.has(it.id)) {
      throw new Error(`${deckDir}: trùng item.id "${it.id}"`);
    }
    itemIds.add(it.id);
  }

  // Kiểm tra đường dẫn ảnh tham chiếu
  for (const ref of extractImageRefs(rawText)) {
    if (ref.includes('..') || path.isAbsolute(ref)) {
      throw new Error(`${deckDir}: đường dẫn ảnh không an toàn "${ref}"`);
    }
    const cleanRef = normalizePosix(ref);
    const fullImg = path.resolve(deckDir, cleanRef);
    const resolvedRoot = path.resolve(deckDir) + path.sep;
    if (!fullImg.startsWith(resolvedRoot) || !fs.existsSync(fullImg)) {
      throw new Error(`${deckDir}: thiếu file ảnh tham chiếu "${cleanRef}"`);
    }
  }

  return {
    meta: {
      id: meta.id.trim(),
      title: meta.title.trim(),
      description: typeof meta.description === 'string' ? meta.description.trim() : '',
      author: typeof meta.author === 'string' && meta.author.trim() ? meta.author.trim() : null,
      kind,
      lang: langList,
      tags: Array.isArray(meta.tags)
        ? meta.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
        : [],
      created: meta.created ?? null,
      updated: meta.updated ?? null,
    },
    cardCount: items.length,
    itemIds,
  };
}

export function packDeterministicSdeck(deckDir) {
  const entries = collectCanonicalEntries(deckDir);
  const contentHash = computeContentHashFromEntries(entries);
  const zipInput = {};
  for (const [relPath, buf] of entries) {
    zipInput[relPath] = [new Uint8Array(buf), { level: 9, mtime: DETERMINISTIC_MTIME }];
  }
  const zipped = zipSync(zipInput, { level: 9, mtime: DETERMINISTIC_MTIME });
  const bytes = Buffer.from(zipped);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { bytes, sha256, contentHash, size: bytes.length };
}

export function checkRetiredIds(prevIds, nextIds, retiredList = []) {
  const retired = new Set(retiredList);
  const missing = [];
  for (const id of prevIds) {
    if (!nextIds.has(id) && !retired.has(id)) {
      missing.push(id);
    }
  }
  missing.sort();
  return { ok: missing.length === 0, missing };
}

function readRetiredIds(deckDir) {
  const retiredPath = path.join(deckDir, 'retired-ids.json');
  if (!fs.existsSync(retiredPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(retiredPath, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error(`${retiredPath}: phải là mảng JSON các item.id`);
  }
  return parsed.filter((x) => typeof x === 'string');
}

function safeGit(repoRoot, args) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function toIsoDate(val) {
  if (!val) return null;
  if (typeof val === 'number') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function findDeckDirs(decksRoot) {
  const results = [];
  if (!fs.existsSync(decksRoot)) return results;
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    if (entries.some((e) => e.isFile() && e.name === 'deck.json')) {
      results.push(dir);
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory() && !ent.name.startsWith('.')) {
        walk(path.join(dir, ent.name));
      }
    }
  }
  walk(decksRoot);
  return results;
}

async function fetchJsonQuiet(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchPublishedItemIds(downloadUrl) {
  try {
    const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    const files = unzipSync(buf);
    const deckBytes = files['deck.json'];
    if (!deckBytes) return null;
    const deck = JSON.parse(Buffer.from(deckBytes).toString('utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(deck?.items)) return null;
    return new Set(deck.items.map((it) => it?.id).filter((id) => typeof id === 'string'));
  } catch {
    return null;
  }
}

function readGitRefItemIds(repoRoot, ref, relDeckJsonPath) {
  const text = safeGit(repoRoot, ['show', `${ref}:${relDeckJsonPath}`]);
  if (!text) return null;
  try {
    const deck = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(deck?.items)) return null;
    return new Set(deck.items.map((it) => it?.id).filter((id) => typeof id === 'string'));
  } catch {
    return null;
  }
}

export async function buildCatalog({
  repoRoot,
  decksRoot = path.join(repoRoot, 'decks'),
  outDir = path.join(repoRoot, 'dist'),
  baseUrl,
  repoMeta,
  checkOnly = false,
  compareRef = null,
  publishedCatalogUrl = null,
  previousCatalog = null,
  defaultAuthor = 'quocviet15t12',
}) {
  const deckDirs = findDeckDirs(decksRoot);
  const seenDeckIds = new Set();

  let prevCat = previousCatalog;
  if (!prevCat && publishedCatalogUrl) {
    prevCat = await fetchJsonQuiet(publishedCatalogUrl);
    if (!prevCat) {
      console.warn(`⚠ Không tải được catalog đã publish (${publishedCatalogUrl}) — bỏ qua so sánh bản trước.`);
    }
  }
  const prevDeckMap = new Map((prevCat?.decks ?? []).map((d) => [d.id, d]));

  const decksOut = [];
  if (!checkOnly) {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
  }

  for (const dir of deckDirs) {
    const validated = validateDeckDir(dir);
    if (seenDeckIds.has(validated.meta.id)) {
      throw new Error(`Trùng meta.id "${validated.meta.id}" giữa các deck trong repo`);
    }
    seenDeckIds.add(validated.meta.id);

    const relFromDecks = normalizePosix(path.relative(decksRoot, dir));
    const parentRel = normalizePosix(path.dirname(relFromDecks));
    const groupPath = parentRel === '.' ? '' : parentRel;
    const slug = path.basename(dir);
    const filename = `${slug}.sdeck`;

    // Kiểm tra bảo toàn item.id
    const retiredIds = readRetiredIds(dir);
    const prevEntry = prevDeckMap.get(validated.meta.id);
    let prevIds = null;
    if (prevEntry?.downloadUrl) {
      prevIds = await fetchPublishedItemIds(prevEntry.downloadUrl);
    } else if (compareRef) {
      const relDeckJson = normalizePosix(path.relative(repoRoot, path.join(dir, 'deck.json')));
      prevIds = readGitRefItemIds(repoRoot, compareRef, relDeckJson);
    }
    if (prevIds) {
      const idCheck = checkRetiredIds(prevIds, validated.itemIds, retiredIds);
      if (!idCheck.ok) {
        throw new Error(
          `${validated.meta.id}: phát hiện ${idCheck.missing.length} item.id bị xóa so với bản trước (${idCheck.missing.slice(0, 10).join(', ')}). Nếu cố ý xóa, hãy khai báo trong retired-ids.json.`
        );
      }
    }

    const packed = packDeterministicSdeck(dir);
    const relDirFromRepo = normalizePosix(path.relative(repoRoot, dir));

    const gitAuthor = safeGit(repoRoot, ['log', '-1', '--format=%an', '--', relDirFromRepo]);
    const author = validated.meta.author || gitAuthor || defaultAuthor;

    const gitUpdated = safeGit(repoRoot, ['log', '-1', '--format=%cI', '--', relDirFromRepo]);
    const gitCreatedLog = safeGit(repoRoot, ['log', '--follow', '--format=%cI', '--', relDirFromRepo]);
    const gitCreated = gitCreatedLog ? gitCreatedLog.split('\n').pop() : '';

    const nowIso = new Date().toISOString();
    const createdAt = toIsoDate(validated.meta.created) || toIsoDate(gitCreated) || nowIso;
    const computedUpdatedAt = toIsoDate(validated.meta.updated) || toIsoDate(gitUpdated) || createdAt;
    const updatedAt =
      prevEntry && prevEntry.contentHash === packed.contentHash && prevEntry.updatedAt
        ? prevEntry.updatedAt
        : computedUpdatedAt;

    const urlSubPath = groupPath ? `${groupPath}/${filename}` : filename;
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const downloadUrl = `${cleanBase}/decks/${urlSubPath}`;

    if (!checkOnly) {
      const destFile = path.join(outDir, 'decks', ...urlSubPath.split('/'));
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      fs.writeFileSync(destFile, packed.bytes);
    }

    const tags = validated.meta.tags.length > 0
      ? validated.meta.tags
      : groupPath
        ? groupPath.split('/').filter(Boolean)
        : [];

    decksOut.push({
      id: validated.meta.id,
      path: groupPath,
      filename,
      title: validated.meta.title,
      description: validated.meta.description,
      author,
      kind: validated.meta.kind,
      lang: validated.meta.lang,
      tags,
      cardCount: validated.cardCount,
      createdAt,
      updatedAt,
      size: packed.size,
      contentHash: packed.contentHash,
      sha256: packed.sha256,
      downloadUrl,
    });
  }

  const catalog = {
    schemaVersion: 1,
    repo: repoMeta,
    generatedAt: new Date().toISOString(),
    decks: decksOut,
  };

  if (!checkOnly) {
    fs.writeFileSync(path.join(outDir, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  }

  return { catalog };
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check-only');
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
  };

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const baseUrl =
    getArg('--base-url') ||
    process.env.CATALOG_BASE_URL ||
    'https://quocviet15t12.github.io/question_bank_01';
  const publishedCatalogUrl =
    getArg('--published-url') ||
    process.env.PUBLISHED_CATALOG_URL ||
    (checkOnly ? null : `${baseUrl.replace(/\/+$/, '')}/catalog.json`);
  const compareRef = getArg('--compare-ref') || (checkOnly ? 'origin/main' : null);

  const { catalog } = await buildCatalog({
    repoRoot,
    baseUrl,
    checkOnly,
    compareRef,
    publishedCatalogUrl,
    repoMeta: {
      id: 'quocviet15t12/question_bank_01',
      name: 'Question Bank 01',
      description: 'Ngân hàng câu hỏi LPIC và PTIT cho TurtleDeck',
      homepage: 'https://github.com/quocviet15t12/question_bank_01',
    },
  });

  console.log(
    `✓ ${checkOnly ? 'Check' : 'Build'} thành công: ${catalog.decks.length} bộ thẻ.`
  );
  for (const d of catalog.decks) {
    console.log(`  - [${d.path || '/'}] ${d.id} (${d.cardCount} câu, ${(d.size / 1024).toFixed(1)} KB, contentHash=${d.contentHash.slice(0, 12)})`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`✕ ${err.message || err}`);
    process.exit(1);
  });
}
