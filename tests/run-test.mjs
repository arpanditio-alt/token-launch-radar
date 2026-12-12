// Local gate test: runs main.ts twice on a fixture snapshot and checks the
// outputs the scorer checks — determinism, coverage, ranks, monotonic value,
// farm steps, dashboard shape, screenshots and the dossier rebuild.
// Usage: node tests/run-test.mjs [snapshot.json]
// With no argument it uses the kit's dev snapshot if present, else a fixture.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const kitSnapshot = join(root, '..', 'token-radar-kit', 'input', 'snapshot.json');
let snapshotPath = process.argv[2] ?? (existsSync(kitSnapshot) ? kitSnapshot : null);

if (snapshotPath === null) {
  // Fixture: 130 protocols, 12 on the watchlist, some live peers per category.
  const protocols = [];
  const categories = ['Dexs', 'Lending', 'RWA', 'Yield'];
  for (let i = 0; i < 130; i++) {
    const live = i >= 118;
    protocols.push({
      slug: `proto-${i}`,
      name: `Protocol ${i}`,
      category: categories[i % categories.length],
      chains: ['Ethereum', 'Base'].slice(0, (i % 2) + 1),
      tvl_usd: live ? 80_000_000 : 6_000_000 + i * 900_000,
      change_7d: (i % 17) - 8,
      mcap_usd: live ? 24_000_000 : null,
      listed_at: '2024-06-01',
      gecko_id: live ? `proto-${i}` : null,
      symbol: live ? `P${i}` : null,
    });
  }
  const watchlist = protocols.filter((p) => p.mcap_usd === null && p.tvl_usd >= 50_000_000).map((p) => p.slug);
  const dir = mkdtempSync(join(tmpdir(), 'radar-fixture-'));
  snapshotPath = join(dir, 'snapshot.json');
  writeFileSync(snapshotPath, JSON.stringify({
    as_of: '2026-11-14', source: 'fixture', floor_usd: 50_000_000, protocols, watchlist,
  }));
}

const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
const run = (label) => {
  const out = mkdtempSync(join(tmpdir(), `radar-${label}-`));
  execFileSync(process.execPath, [join(root, 'main.ts'), '--input', snapshotPath], {
    env: { ...process.env, MAKEFUN_OUTPUT_DIR: out },
    stdio: 'pipe',
  });
  return out;
};
const hashTree = (dir, prefix = '') => {
  const entries = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) entries.push(...hashTree(path, `${prefix}${name}/`));
    else entries.push(`${prefix}${name} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
  }
  return entries;
};

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const out1 = run('one');
const out2 = run('two');
check('two runs byte-identical', JSON.stringify(hashTree(out1)) === JSON.stringify(hashTree(out2)));

const board = JSON.parse(readFileSync(join(out1, 'board.json'), 'utf8'));
const rows = board.rows;
const slugs = new Set(snapshot.protocols.map((p) => p.slug));
check('board rows 100..4000', rows.length >= 100 && rows.length <= 4000, `${rows.length} rows`);
check('board <= 8 MiB', statSync(join(out1, 'board.json')).size <= 8 * 1024 * 1024);
check('slugs unique and in snapshot', new Set(rows.map((r) => r.slug)).size === rows.length &&
  rows.every((r) => slugs.has(r.slug)));
const covered = snapshot.watchlist.filter((s) => rows.some((r) => r.slug === s)).length;
check('watchlist coverage 100%', covered === snapshot.watchlist.length, `${covered}/${snapshot.watchlist.length}`);
const byRank = [...rows].sort((a, b) => a.rank - b.rank);
check('ranks exactly 1..N', byRank.every((r, i) => r.rank === i + 1));
check('implied value non-increasing by rank',
  byRank.every((r, i) => i === 0 || r.implied_value_usd <= byRank[i - 1].implied_value_usd));
check('implied values positive integers, not all equal',
  rows.every((r) => Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd > 0) &&
  byRank[0].implied_value_usd !== byRank[byRank.length - 1].implied_value_usd);
check('farm steps 3..12 strings of 20..600 chars',
  rows.every((r) => r.farm_steps.length >= 3 && r.farm_steps.length <= 12 &&
    r.farm_steps.every((s) => s.trim().length >= 20 && s.trim().length <= 600)),
  `${rows[0].farm_steps.length} steps on rank 1`);
check('every farm step states cost and time',
  rows.every((r) => r.farm_steps.every((s) => s.includes('Cost:') && s.includes('Time:'))));

const dashFiles = readdirSync(join(out1, 'dashboard'));
const dashBytes = dashFiles.reduce((n, f) => n + statSync(join(out1, 'dashboard', f)).size, 0);
check('dashboard has index.html + css + js', dashFiles.includes('index.html') &&
  dashFiles.some((f) => f.endsWith('.css')) && dashFiles.some((f) => f.endsWith('.js')),
  dashFiles.join(', '));
check('dashboard source under 64 KB (dossier shows it whole)', dashBytes < 65_536, `${dashBytes} bytes`);
const dashText = dashFiles.map((f) => readFileSync(join(out1, 'dashboard', f), 'utf8')).join('\n');
check('no http(s) in dashboard attributes/styles/imports',
  !/(href|src)\s*=\s*["']https?:/i.test(dashText) && !/@import|url\(\s*["']?https?:/i.test(dashText) &&
  !/(from|import|require)\s*\(?\s*["']https?:/i.test(dashText));

const shots = readdirSync(join(out1, 'screenshots')).filter((f) => !f.startsWith('.'));
check('screenshots 3..4', shots.length >= 3 && shots.length <= 4, shots.join(', '));
for (const shot of shots) {
  const bytes = readFileSync(join(out1, 'screenshots', shot));
  const isPng = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const width = isPng ? bytes.readUInt32BE(16) : 0;
  const height = isPng ? bytes.readUInt32BE(20) : 0;
  check(`screenshot ${shot} PNG, <=512 KiB, long<=1440, short>=800`,
    isPng && bytes.length <= 512 * 1024 && Math.max(width, height) <= 1440 && Math.min(width, height) >= 800,
    `${width}x${height}, ${bytes.length} bytes`);
}

const dossier = readFileSync(join(out1, 'dossier.json'));
check('dossier <= 1.5 MiB', dossier.length <= 1.5 * 1024 * 1024, `${dossier.length} bytes`);
const { buildDossier } = await import(join(root, 'vendor', 'makefun-board.ts'));
const rebuilt = buildDossier(out1, { text_max_bytes: 65_536 });
check('dossier byte-for-byte buildDossier(output)', Buffer.from(rebuilt).equals(dossier));

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
