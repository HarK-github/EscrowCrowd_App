// agent/index.js
// Starts both the verifier worker and the periodic keeper worker.
// Can be run standalone (with /health if PORT is set) or embedded inside backend/server.js.
import 'dotenv/config';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { startVerifierWorker } from './verifier.js';
import { startKeepers } from './keepers.js';

let started = null;

/**
 * Starts the autonomous verifier and keeper background loops once per process.
 */
export function startAgentWorkers() {
  if (started) return started;
  const verifier = startVerifierWorker();
  const keepers = startKeepers();
  started = { verifier, keepers };
  return started;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  startAgentWorkers();

  const PORT = process.env.PORT;
  if (PORT) {
    http
      .createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'healthy', uptime: process.uptime() }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('PledgeProof agent running');
      })
      .listen(PORT, () => console.log(`[Agent] Health server listening on port ${PORT}`));
  }
}
