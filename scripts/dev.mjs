#!/usr/bin/env node
// Runs the API (node --watch) and the Vite dev server side by side, with
// prefixed output. Ctrl+C stops both; if either exits, the other is stopped.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const color = process.stdout.isTTY ? (c, s) => `\x1b[${c}m${s}\x1b[0m` : (_c, s) => s;

const procs = [
  { name: 'api', code: 36, cwd: 'server', args: ['run', 'dev'] },
  { name: 'web', code: 35, cwd: 'client', args: ['run', 'dev'] },
];

let stopping = false;
const children = procs.map(({ name, code, cwd, args }) => {
  const child = spawn(npm, args, {
    cwd: path.join(root, cwd),
    env: { ...process.env, FORCE_COLOR: process.stdout.isTTY ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin,
    // Own process group, so stopping reaches npm's children (node --watch, vite) too.
    detached: !isWin,
  });
  const prefix = color(code, `[${name}]`);
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) out.write(`${prefix} ${line}\n`);
    });
    stream.on('end', () => buf && out.write(`${prefix} ${buf}\n`));
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (status, signal) => {
    if (!stopping) {
      console.error(`${prefix} exited (${signal ?? status}); stopping the other process`);
      stop(status || 1);
    }
  });
  return child;
});

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) kill(c);
  setTimeout(() => process.exit(code), 800);
}

function kill(child) {
  try {
    if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    // already gone
  }
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
