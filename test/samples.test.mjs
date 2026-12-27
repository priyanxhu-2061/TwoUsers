// Runs the real command on sample apps in five languages, with and without planted mistakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/twousers.mjs');
const cli = (...args) => new Promise((resolve) => execFile('node', [CLI, ...args], { encoding: 'utf8' }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr })));
const SAMPLES = {
  node: ['node', ['--version'], ['note.view bob', 'account.change bob', 'account.change admin']],
  go: ['go', ['version'], ['note.delete bob']],
  php: ['php', ['--version'], ['note.change bob', 'note.change admin']],
  java: ['java', ['-version'], ['note.list bob', 'note.list admin']],
  python: ['python3', ['--version'], ['note.view bob', 'note.view signed out', 'note.delete bob']],
};
let port = 4810;
test('sample apps', { concurrency: 4 }, async (t) => {
  await Promise.all(Object.entries(SAMPLES).flatMap(([lang, [tool, args, planted]]) => ['0', '1'].map((bugs) => {
    const p = String(port++);
    return t.test(`${lang}, ${bugs === '1' ? 'finds exactly the planted mistakes' : 'raises no false alarm'}`, async (t) => {
      if (spawnSync(tool, args).status !== 0) return t.skip(`${tool} is not installed`);
      const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tu-'));
      t.after(() => fs.rmSync(out, { recursive: true, force: true }));
      assert.equal((await cli('prepare', path.join(ROOT, 'samples', lang), '--out', out)).code, 0);
      const run = path.join(out, lang);
      const plan = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples', lang, 'plan.json'), 'utf8').replaceAll('4801', p));
      plan.app.env.BUGS = bugs;
      fs.writeFileSync(path.join(run, 'plan.json'), JSON.stringify(plan));
      await cli('confirm', '--run', run);
      const r = await cli('access', '--run', run, '--allow-code');
      assert.equal(r.code, bugs === '1' ? 2 : 0, r.stdout + r.stderr);
      const cells = JSON.parse(fs.readFileSync(path.join(run, 'results.json'), 'utf8')).results.flatMap((x) => Object.entries(x.cells).map(([a, c]) => [`${x.id} ${a}`, c]));
      assert.deepEqual(cells.filter(([, c]) => c.verdict === 'problem').map(([n]) => n).sort(), bugs === '1' ? [...planted].sort() : []);
      assert.deepEqual(cells.filter(([, c]) => !['ok', 'problem'].includes(c.verdict)), []);
      if (lang === 'php' && bugs === '1') assert.match(r.stdout, /answered 403 as if it had refused/);
    });
  })));
});
