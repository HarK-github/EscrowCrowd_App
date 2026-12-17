// agent/index.js
// Starts both the verifier worker and the periodic keeper worker.
// Exposes /health if PORT is set (allows running on Render Web Service or Background Worker).
import 'dotenv/config';
import http from 'node:http';
import { startVerifierWorker } from './verifier.js';
import { startKeepers } from './keepers.js';

startVerifierWorker();
startKeepers();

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
