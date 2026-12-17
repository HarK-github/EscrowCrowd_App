// agent/index.js
// Starts both the verifier worker and the periodic keeper worker.
import 'dotenv/config';
import { startVerifierWorker } from './verifier.js';
import { startKeepers } from './keepers.js';

startVerifierWorker();
startKeepers();
