// npm start: runs the server, and starts it again when it exits to finish an update
// (exit code RESTART_EXIT_CODE). Any other exit, including Ctrl+C, ends this too, so
// it behaves like `node server.js` otherwise. Arguments are passed on to the server.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESTART_EXIT_CODE } from '../server/update/updater.js';

const server = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.js');
let child = null;

function start() {
  child = spawn(process.execPath, [server, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, TI_SUPERVISED: '1' },
  });
  child.on('exit', (code, signal) => {
    if (code === RESTART_EXIT_CODE) {
      console.log('\nStarting the new version…\n');
      start();
      return;
    }
    process.exit(code ?? (signal ? 1 : 0));
  });
}

// Ctrl+C in the terminal reaches the server as well; wait for it to stop, then stop too.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => child?.kill(signal));
}

start();
