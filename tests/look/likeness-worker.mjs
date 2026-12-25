import { parentPort } from 'node:worker_threads';
import { likeness } from './clip.mjs';

parentPort.on('message', ([original, drawing]) => parentPort.postMessage(likeness(original, drawing)));
