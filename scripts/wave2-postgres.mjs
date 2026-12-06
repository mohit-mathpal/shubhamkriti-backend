import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const workspace=fileURLToPath(new URL('../../',import.meta.url));
const directory=path.join(workspace,'.tmp','wave2-postgres-'+randomUUID());
mkdirSync(directory,{recursive:true});
const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
const bin='C:/Program Files/PostgreSQL/18/bin/';
for(const [exe,args] of [['initdb.exe',['-D',directory,'-A','trust','-U','wave2_test','--encoding=UTF8','--locale=C']],['pg_ctl.exe',['-D',directory,'-l',path.join(directory,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -c timezone=UTC`,'-w','start']]]){
 const r=spawnSync(bin+exe,args,{windowsHide:true,stdio:'inherit'});if(r.status!==0)process.exit(r.status??1);
}
writeFileSync(new URL('../.tmp/wave2-postgres.json',import.meta.url),JSON.stringify({directory,url:`postgresql://wave2_test@127.0.0.1:${port}/postgres`,port}));
console.log('Created a fresh loopback-only PostgreSQL 18 cluster for disposable tests.');
