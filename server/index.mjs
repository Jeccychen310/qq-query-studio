import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { openDatabase } from './db.mjs';
import { createApp } from './app.mjs';
import { startWorker } from './jobs.mjs';
import { startStudioWorker } from './studio.mjs';

// Node's native env loader avoids adding another dependency. Render supplies real env vars.
try{process.loadEnvFile('.env');}catch(e){if(e.code!=='ENOENT')throw e;}
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const db=await openDatabase();
const app=createApp(db,{staticDir:resolve(root,'dist')});
const stopWorker=startWorker(db);
const stopStudioWorker=startStudioWorker(db);
const server=app.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>console.log(`Query Studio listening on port ${Number(process.env.PORT)||3000}`));
let exiting=false;
async function shutdown(){if(exiting)return;exiting=true;stopWorker();const draining=stopStudioWorker();server.close();setTimeout(()=>process.exit(0),25000).unref();await draining;await db.close();process.exit(0);}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
