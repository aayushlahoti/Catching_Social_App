const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const ngrok = require('@ngrok/ngrok');
const rootDir = path.resolve(__dirname, '..');
const frontendDir = path.join(rootDir, 'Frontend');
const viteBin = path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');
const backendPort = Number(process.env.PORT) || 8000;
const children = [];
let tunnel;
let stopping = false;

function stopAll(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;

  const closeTunnel = tunnel ? tunnel.close().catch((error) => {
    console.error('Could not close the ngrok tunnel cleanly:', error.message);
  }) : Promise.resolve();

  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
  }

  closeTunnel.finally(() => {
    if (children.every((child) => child.exitCode !== null || child.signalCode !== null)) {
      process.exit(exitCode);
    }
  });
}

function startChild(command, args, options, label) {
  const child = spawn(command, args, { stdio: 'inherit', ...options });
  child.label = label;
  children.push(child);

  child.on('error', (error) => {
    child.startupError = error;
    console.error(`${label} failed to start:`, error.message);
    stopAll(1);
  });
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`${label} exited${signal ? ` after ${signal}` : ` with code ${code}`}.`);
      stopAll(code || 1);
    }
  });

  return child;
}

function isListening(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(800);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });
}

async function waitForPort(port, label, child) {
  const deadline = Date.now() + 60_000;

  while (Date.now() < deadline) {
    if (child.startupError) throw child.startupError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${label} exited before port ${port} became ready.`);
    }
    if (await isListening(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  throw new Error(`${label} did not start listening on port ${port} within 60 seconds.`);
}

function buildFrontend() {
  return new Promise((resolve, reject) => {
    const build = spawn(process.execPath, [viteBin, 'build'], {
      cwd: frontendDir,
      env: process.env,
      stdio: 'inherit',
    });

    build.once('error', reject);
    build.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Frontend build failed with exit code ${code}.`));
    });
  });
}

async function main() {
  if (!process.env.NGROK_AUTHTOKEN) {
    throw new Error('Set NGROK_AUTHTOKEN in the root .env file before running npm run dev.');
  }
  if (!fs.existsSync(viteBin)) {
    throw new Error('Frontend dependencies are missing. Run npm install --prefix Frontend first.');
  }

  console.log('Building the frontend for the HTTPS app...');
  await buildFrontend();

  const backend = startChild(process.execPath, [path.join(rootDir, 'server.js')], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(backendPort),
      SERVE_FRONTEND: 'true',
    },
  }, 'Backend');

  await waitForPort(backendPort, 'Backend', backend);

  const options = {
    addr: `http://127.0.0.1:${backendPort}`,
    authtoken_from_env: true,
  };
  if (process.env.NGROK_DOMAIN) options.domain = process.env.NGROK_DOMAIN;

  tunnel = await ngrok.forward(options);
  console.log('\n✅ HTTPS application is ready:');
  console.log(`   Public HTTPS: ${tunnel.url()}`);
  console.log(`   Local server: http://localhost:${backendPort}`);
  console.log('   The public URL serves the built app, API, uploads, and Socket.IO through one origin.');
  console.log('   Keep this terminal open while using the app. Press Ctrl+C to stop the server and tunnel.\n');
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
process.stdin.resume();

main().catch((error) => {
  console.error('\nDevelopment startup failed:', error.message);
  stopAll(1);
});
