import { createApp } from './app.js';
import { PORT, EXPECTED_ORIGIN, DATA_DIR } from './config.js';
import fs from 'fs';

const app = createApp();

// Deterministic port, kernel-exclusive, no fallback
const server = app.listen({port: PORT, host:'127.0.0.1', exclusive:true}, ()=>{
  console.log(`Karta server listening on ${EXPECTED_ORIGIN}`);
  console.log(`DATA_DIR=${DATA_DIR}`);
});

server.on('error', (err)=>{
  if(err.code==='EADDRINUSE'){
    console.error(`Port ${PORT} already in use — another Karta instance running on same DATA_DIR or unrelated app occupying port. No fallback.`);
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

// Graceful close flush
process.on('SIGINT', ()=>{ server.close(()=>process.exit(0)); });
process.on('SIGTERM', ()=>{ server.close(()=>process.exit(0)); });
