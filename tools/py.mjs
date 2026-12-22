// Runs the reader's Python (the venv under .local) the same way on Windows and Linux: node tools/py.mjs <args>
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
const win = process.platform === 'win32';
const venv = `.local/reader-venv/${win ? 'Scripts/python.exe' : 'bin/python'}`;
const py = existsSync(venv) ? venv : win ? 'python' : 'python3';
const r = spawnSync(py, process.argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 1);
