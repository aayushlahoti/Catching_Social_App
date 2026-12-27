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
const frontendPort = Number(process.env.FRONTEND_PORT) || 5173;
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

async function main() {
  if (!process.env.NGROK_AUTHTOKEN) {
    throw new Error('Set NGROK_AUTHTOKEN in the root .env file before running npm run dev.');
  }
  if (!fs.existsSync(viteBin)) {
    throw new Error('Frontend dependencies are missing. Run npm install --prefix Frontend first.');
  }

  process.env.PORT = String(backendPort);
  process.env.FRONTEND_PORT = String(frontendPort);
  const backend = startChild(process.execPath, [path.join(rootDir, 'server.js')], {
    cwd: rootDir,
    env: process.env,
  }, 'Backend');
  const frontend = startChild(process.execPath, [viteBin, '--host', '0.0.0.0', '--strictPort'], {
    cwd: frontendDir,
    env: { ...process.env, NGROK_TUNNEL: 'true' },
  }, 'Frontend');

  await Promise.all([
    waitForPort(backendPort, 'Backend', backend),
    waitForPort(frontendPort, 'Frontend', frontend),
  ]);

  const options = {
    addr: `http://127.0.0.1:${frontendPort}`,
    authtoken_from_env: true,
  };
  if (process.env.NGROK_DOMAIN) options.domain = process.env.NGROK_DOMAIN;

  tunnel = await ngrok.forward(options);
  console.log('\n✅ HTTPS tunnel is ready:');
  console.log(`   HTTPS tunnel: ${tunnel.url()}`);
  console.log(`   Local app:    http://localhost:${frontendPort}`);
  console.log('   Keep this terminal open while using the tunnel. Press Ctrl+C to stop all services.\n');
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

main().catch((error) => {
  console.error('\nDevelopment startup failed:', error.message);
  stopAll(1);
});
