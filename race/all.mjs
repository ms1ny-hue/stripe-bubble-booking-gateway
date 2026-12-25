// npm run race:all: the whole sale in five larger settings, side by side. Takes a minute or two and needs about 4 GB of memory.
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {check} from './flow.mjs';
const SETTINGS = [{asks: 1, settles: 2, cancels: 1, atOnce: 3}, {asks: 2, settles: 1, cancels: 1, days: 1, atOnce: 2}, {people: ['Ana', 'Ben', 'Cleo'], asks: 1, settles: 1, cancels: 1, days: 1, atOnce: 2}, {asks: 2, settles: 2, cancels: 1, atOnce: 2}, {asks: 1, settles: 2, cancels: 1, days: 1, atOnce: 3}];
if (!isMainThread) { const r = check(workerData); parentPort.postMessage(r); }
else {
  const all = await Promise.all(SETTINGS.map(s => new Promise((ok, no) => new Worker(new URL(import.meta.url), {workerData: s, resourceLimits: {maxOldGenerationSizeMb: 6000}}).once('message', r => { console.log(`${r.situations.toLocaleString('en-US').padStart(9)} situations`, JSON.stringify(s), r.double ?? r.stuck ?? r.wrong ?? 'nothing wrong'); ok(r); }).once('error', no))));
  console.log(`\n${all.reduce((n, r) => n + r.situations, 0).toLocaleString('en-US')} situations. ${all.every(r => !r.double && !r.stuck && !r.wrong) ? 'No double sale, nothing stuck, and the buyer always has the item.' : 'Something is wrong. See above.'}`);
}
