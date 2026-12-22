'use strict';
// One SQLite database for Hub and POS. Existing JSON files stay untouched during
// one-time import and are never treated as the current source once migrated.
const fs=require('node:fs'),path=require('node:path');
const FILES=['records.json','config.json','leaves.json','kasbon.json','kasbon_payments.json','notifications.json','admin_notifications.json','jadwal.json','payroll_locks.json','sessions.json','keuangan.json','hpp.json','invoice.json','failed_attempts.json','pos-data.json','audit.json','business-targets.json','management.json','passkeys.json'];
function openStorage(dir,enabled){
  const dbFile=path.join(dir,'erlys-hub.sqlite');
  if(!enabled){
    if(fs.existsSync(dbFile))throw Error('Database terpadu sudah ada. Jangan kembali ke JSON lama; aktifkan HUB_STORAGE=sqlite.');
    return null;
  }
  const {DatabaseSync}=require('node:sqlite');
  fs.mkdirSync(dir,{recursive:true});
  const db=new DatabaseSync(dbFile);
  fs.chmodSync(dbFile,0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS documents(name TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value))); CREATE TABLE IF NOT EXISTS schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);');
  const get=db.prepare('SELECT value FROM documents WHERE name=?');
  const put=db.prepare('INSERT INTO documents(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
  const validName=file=>{const name=path.basename(file);if(!FILES.includes(name))throw Error('File database tidak dikenal');return name};
  function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
  transaction(()=>{
    if(db.prepare("SELECT value FROM schema_meta WHERE key='import-v1'").get())return;
    if(db.prepare('SELECT count(*) AS n FROM documents').get().n)throw Error('Database belum ditandai selesai migrasi');
    for(const name of FILES){
      const f=path.join(dir,name);
      if(!fs.existsSync(f))continue;
      const raw=fs.readFileSync(f,'utf8'); JSON.parse(raw);
      put.run(name,raw);
    }
    db.prepare("INSERT INTO schema_meta(key,value) VALUES('import-v1',?)").run(new Date().toISOString());
  });
  return {
    kind:'sqlite',
    read(file){const row=get.get(validName(file));if(!row)throw Object.assign(Error('Dokumen belum tersedia'),{code:'ENOENT'});return JSON.parse(row.value)},
    write(file,value){put.run(validName(file),JSON.stringify(value))},
    writeMany(entries){return transaction(()=>{for(const [file,value] of entries)put.run(validName(file),JSON.stringify(value))})},
    ensure(file,value){const name=validName(file);db.prepare('INSERT OR IGNORE INTO documents(name,value) VALUES(?,?)').run(name,JSON.stringify(value))},
    // Capture all logical documents from the same committed database snapshot.
    backup(){return db.prepare('SELECT name,value FROM documents ORDER BY name').all().map(x=>({name:x.name,data:Buffer.from(x.value)}))},
    close(){db.close()}
  };
}
module.exports={openStorage,FILES};
