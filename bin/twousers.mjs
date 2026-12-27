#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { UserError } from '../lib/errors.mjs';
import { prepare, scanCopy } from '../lib/copy.mjs';
import { checkPlan, confirm, forgetRules, isConfirmed, readPlan, rulesTable } from '../lib/plan.mjs';
import { findRoutes, notCovered } from '../lib/routes.mjs';
import { runSetup, startApp } from '../lib/server.mjs';
import { testAccess } from '../lib/access.mjs';
import { count, text, writeReport } from '../lib/report.mjs';
import { Places } from '../lib/places.mjs';
import { testForget } from '../lib/forget.mjs';
import { forgetProblems, forgetText, writeForget } from '../lib/forget-report.mjs';

const HELP = `TwoUsers

  prepare <folder or github link> [--out DIR]   copy the app without its keys, and list addresses that point at one record
  rules --run DIR                               check plan.json and show what will be tested
  confirm --run DIR                             store that the user agreed to these rules
  access --run DIR --allow-code                 start the copy and test every action as every user
  forget --run DIR --allow-code                 start the copy, delete a test account and look for what is left

Exit codes of access and forget: 0 no problems, 2 problems found, 1 could not run.`;

async function main() {
  let a;
  try { a = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, run: { type: 'string' }, 'allow-code': { type: 'boolean' }, help: { type: 'boolean' } } }); } catch (e) { throw new UserError(e.message); }
  const [cmd, target] = a.positionals;
  if (!cmd || a.values.help) return console.log(HELP);
  if (cmd === 'prepare') {
    if (!target) throw new UserError('Give a folder or a GitHub link.');
    const p = prepare(target, a.values.out);
    const block = (t, x) => console.log(`${t}${x.length ? `\n${x.map((y) => `  ${y}`).join('\n')}` : ' none'}`);
    console.log(`Run folder: ${p.dir}\nCopy of the app: ${p.app}`);
    block('Left out of the copy:', p.leftOut);
    block('Must be changed in the copy before it can run:', scanCopy(p.app));
    return block('Addresses that point at one record:', findRoutes(p.app).map((r) => `${r.method} ${r.path}  ${r.where}`));
  }
  if (!['rules', 'confirm', 'access', 'forget'].includes(cmd)) throw new UserError(`Unknown command: ${cmd}\n\n${HELP}`);
  if (!a.values.run) throw new UserError('Missing --run');
  const dir = path.resolve(a.values.run);
  if (!fs.existsSync(path.join(dir, 'app'))) throw new UserError(`${dir} has no copy of an app. Use prepare first.`);
  if (cmd === 'confirm') { confirm(dir); return console.log('Rules confirmed.'); }
  const raw = readPlan(dir), plan = checkPlan(raw), root = path.join(dir, 'app');
  const missing = plan.resources.length ? notCovered(findRoutes(root), plan) : [];
  if (cmd === 'rules') {
    console.log([plan.resources.length && rulesTable(plan), plan.forget && forgetRules(plan)].filter(Boolean).join('\n\n'));
    if (plan.notTested.length) console.log(`\nLeft out on purpose:\n${plan.notTested.map((n) => `  ${n.method} ${n.path}: ${n.reason}`).join('\n')}`);
    if (missing.length) console.log(`\nIn the code, but not in the plan:\n${missing.map((m) => `  ${m.method} ${m.path}  ${m.where.join(', ')}`).join('\n')}`);
    return console.log(isConfirmed(raw) ? '\nConfirmed.' : '\nNot confirmed yet.');
  }
  if (cmd === 'access' && !plan.resources.length) throw new UserError('plan.json has no "resources", so there is no access to test.');
  if (cmd === 'forget' && !plan.forget) throw new UserError('plan.json has no "forget" part, so there is no deletion to test.');
  if (!a.values['allow-code']) throw new UserError("This runs the app's own code on this computer. Add --allow-code once the user has agreed.");
  if (!isConfirmed(raw)) throw new UserError('The rules are not confirmed, or they changed since. Show them to the user (rules), then use confirm.');
  const real = scanCopy(root);
  if (real.length) throw new UserError(`The copy still points at real services. Change these lines in the copy first:\n${real.map((x) => `  ${x}`).join('\n')}`);
  const cwd = path.join(root, plan.app.cwd);
  if (!fs.existsSync(cwd)) throw new UserError(`The folder ${plan.app.cwd} does not exist in the app.`);
  runSetup(plan.app.setup, cwd, plan.app.env, console.error);
  const home = path.join(dir, 'home'), temp = path.join(dir, 'temp');
  let output = () => '', places;
  if (cmd === 'forget') {
    fs.mkdirSync(temp, { recursive: true });
    plan.app.env = { TMPDIR: temp, TEMP: temp, TMP: temp, ...plan.app.env }; // so that temporary files are found
    places = new Places({ folders: [['', root], ['home/', home], ['temp/', temp]], databases: plan.forget.databases, commands: plan.forget.commands, cwd, output: () => output() });
  }
  const app = await startApp(plan.app, cwd, home);
  output = app.output;
  const quit = () => { app.stop(); process.exit(1); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
  const name = JSON.parse(fs.readFileSync(path.join(dir, 'source.json'), 'utf8')).name, testedAt = new Date().toISOString();
  if (cmd === 'forget') {
    let d;
    try { d = { name, testedAt, ...await testForget(plan, places, { cwd, say: console.error }) }; } finally { app.stop(); fs.writeFileSync(path.join(dir, 'app-output.log'), app.output()); }
    writeForget(dir, d);
    console.log(`${forgetText(d)}\nReport: ${path.join(dir, 'forget.html')}`);
    if (forgetProblems(d)) process.exitCode = 2;
    return;
  }
  let results;
  try { results = await testAccess(plan, (r) => console.error(`tested: ${r.action} ${r.resource}`)); } finally { app.stop(); fs.writeFileSync(path.join(dir, 'app-output.log'), app.output()); }
  const data = { name, testedAt, everyone: plan.everyone, results, missing, notTested: plan.notTested };
  writeReport(dir, data);
  console.log(`${text(data)}\nReport: ${path.join(dir, 'report.html')}`);
  if (count(results).problem) process.exitCode = 2;
}
main().catch((e) => { console.error(e instanceof UserError ? e.message : e); process.exitCode = 1; });
