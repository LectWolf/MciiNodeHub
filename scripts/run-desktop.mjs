import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve('.');
const manifest = join(root, 'src-tauri', 'Cargo.toml');
const bin = join(root, 'src-tauri', 'target', 'debug', 'mcii-desktop.exe');

const build = spawnSync('cargo', ['build', '--manifest-path', manifest], {
  stdio: 'inherit',
  shell: process.platform === 'win32'
});
if (build.status !== 0) process.exit(build.status ?? 1);
if (!existsSync(bin)) {
  console.error('Desktop binary not found at', bin);
  process.exit(1);
}

const child = spawn(bin, [], { stdio: 'inherit', env: process.env });
child.on('exit', code => process.exit(code ?? 0));
