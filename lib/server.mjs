// Starts and stops the copied app, without the tester's own keys and settings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { UserError } from './errors.mjs';

const SAFE = /^(PATH|USER|LOGNAME|SHELL|LANG|LC_.*|TERM|TMPDIR|TEMP|TMP|TZ|SystemRoot|SystemDrive|ComSpec|PATHEXT|ProgramFiles.*|ProgramData|JAVA_HOME|GOROOT|DOTNET_ROOT|NVM_DIR|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|REQUESTS_CA_BUNDLE|PIP_CERT|CARGO_HTTP_CAINFO)$/i;
const base = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => SAFE.test(k)));

export function setupEnv(env) {
  const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|GOPATH|GOFLAGS|GOPROXY|CARGO_HOME|RUSTUP_HOME|https?_proxy|no_proxy)$/i.test(k)));
  return { ...base(), ...own, ...env };
}
export function appEnv(env, home) {
  fs.mkdirSync(home, { recursive: true });
  const real = os.homedir(), keep = (k, d) => process.env[k] || path.join(real, d);
  return { ...base(),
    // An empty home folder, so cloud logins saved there cannot be used.
    HOME: home, USERPROFILE: home,
    CARGO_HOME: keep('CARGO_HOME', '.cargo'), RUSTUP_HOME: keep('RUSTUP_HOME', '.rustup'), GOPATH: keep('GOPATH', 'go'), NUGET_PACKAGES: keep('NUGET_PACKAGES', path.join('.nuget', 'packages')),
    // Programs that respect proxy settings cannot reach the internet. Others still can.
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1',
    ...env };
}

export function runSetup(commands, cwd, env, log) {
  for (const cmd of commands) {
    log(`setup: ${cmd}`);
    const r = spawnSync(cmd, { cwd, env: setupEnv(env), shell: true, encoding: 'utf8', timeout: 600000, maxBuffer: 1e8 });
    if (r.status !== 0) throw new UserError(`Setup failed: ${cmd}\n${`${r.stdout || ''}${r.stderr || r.error || ''}`.slice(-3000)}`);
  }
}

const answers = async (url) => { try { await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) }); return true; } catch { return false; } };

export async function startApp(app, cwd, home) {
  if (await answers(app.url)) throw new UserError(`Something is already running at ${app.url}. Stop it, or use another port in the plan, so that the right app gets tested.`);
  const win = process.platform === 'win32';
  const env = appEnv(app.env, home);
  const child = spawn(app.start, { cwd, env, shell: true, detached: !win, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const keep = (d) => { if (output.length < 1e6) output += d; };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  let ended = false; child.on('exit', () => { ended = true; }); child.on('error', () => { ended = true; });
  const stop = () => {
    if (app.stop) spawnSync(app.stop, { cwd, env, shell: true, timeout: 60000 });
    try { if (win) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']); else process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ }
  };
  const end = Date.now() + app.waitSeconds * 1000;
  while (Date.now() < end && !ended) { if (await answers(app.url + app.ready)) return { stop, output: () => output }; await new Promise((r) => setTimeout(r, 200)); }
  stop();
  throw new UserError(`The app ${ended ? 'stopped before it was ready' : `did not answer within ${app.waitSeconds} seconds`}. Its last output:\n${output.slice(-3000)}`);
}
