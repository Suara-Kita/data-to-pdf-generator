const { config } = require('dotenv');
const { spawn } = require('child_process');
const { resolve } = require('path');

config();

const port = process.env.PORT || '3001';
const cwd = resolve(__dirname, '..');

console.log(`> Starting Next.js on port ${port}...`);

const child = spawn('npx', ['next', 'dev', '-p', port], {
  cwd,
  stdio: 'inherit',
  env: { ...process.env, PORT: port },
});

child.on('close', (code) => {
  process.exit(code ?? 0);
});
