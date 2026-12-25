// The real Swift app speaking to a disposable server. No pairing or data from this Mac.
import { afterEach, beforeEach, expect, test as bunTest } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pairDevice, seedSession, startServer, type Srv } from "../../app/tests/helpers";

const cli = process.env.MONET_TEST_CLI!;
const test = bunTest.skipIf(!cli);
const sha = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
let srv: Srv, cookie: string, home: string, archive: string, mac: Awaited<ReturnType<typeof pairDevice>>;

beforeEach(async () => {
  srv = await startServer();
  cookie = await seedSession(srv);
  mac = await pairDevice(srv, cookie, "mac");
  home = join(srv.dir, "home"); archive = join(srv.dir, "archive");
  mkdirSync(home); mkdirSync(archive);
  writeFileSync(join(home, "token"), mac.token, { mode: 0o600 });
});
afterEach(async () => { await srv?.stop(); });

function run(...args: string[]) {
  const p = Bun.spawnSync([cli, ...args]);
  if (p.exitCode) throw new Error(p.stderr.toString());
  return JSON.parse(p.stdout.toString());
}
const copy = () => run("archive", "--server", srv.origin, "--home", home, "--dir", archive);

test("offline inspection counts hidden and empty files, refuses links and flags overlap with photo sources",()=>{
  const dir=join(srv.dir,"Folder");
  mkdirSync(join(dir,"Empty"),{recursive:true});
  writeFileSync(join(dir,".note"),"abc");
  writeFileSync(join(dir,"zero"),"");
  const inspect=(...args:string[])=>run("inspect","--private",dir,...args);
  expect(inspect()).toMatchObject({files:2,folders:2,bytes:3,hidden:1,issues:0,mediaOverlap:false});
  expect(inspect("--dir",join(dir,"Archive"))).toMatchObject({issues:1});
  expect(inspect("--folder",srv.dir)).toMatchObject({mediaOverlap:true});
  symlinkSync(home,join(dir,"Link"));
  const result=inspect();
  expect(result).toMatchObject({files:2,issues:1});
  expect(result.examples[0]).toContain("Link");
  expect(JSON.stringify(result)).not.toContain("token");
});

test("looking for offline snapshots on the wrong disk leaves it untouched",()=>{
  expect(run("snapshots","--dir",archive)).toEqual([]);
  expect(readdirSync(archive)).toEqual([]);
});

async function photo(beforeCopy?: (id:number)=>Promise<void>) {
  const original = join(srv.dir, "source.jpg");
  expect(Bun.spawnSync(["vips", "black", original, "120", "60"]).exitCode).toBe(0);
  const bytes = readFileSync(original);
  const r = await srv.fetch("/api/upload/" + sha(bytes) + "?name=See.jpg&offset=0&total=" + bytes.length, { method: "PUT", cookie, body: bytes });
  expect(r.status).toBe(200);
  if (beforeCopy) await beforeCopy((srv.db().query("SELECT id FROM item").get() as any).id);
  expect(copy()).toMatchObject({ copied: 1, failed: 0 });
  const path = join(archive, readdirSync(archive, { recursive: true }).find(f => String(f).includes(sha(bytes))) as string);
  expect(readFileSync(path)).toEqual(bytes);
  return { path, bytes };
}

test("a missing photo is copied again even after the archive cursor passed it", async () => {
  const { path, bytes } = await photo();
  rmSync(path);
  expect(copy()).toMatchObject({ copied: 1, failed: 0 });
  expect(readFileSync(path)).toEqual(bytes);
});

test("a same-size corrupt photo is detected, retained for inspection and replaced with verified bytes", async () => {
  const { path, bytes } = await photo();
  const bad = Buffer.from(bytes); bad[0] ^= 1;
  writeFileSync(path, bad);
  expect(copy()).toMatchObject({ copied: 1, failed: 0 });
  expect(readFileSync(path)).toEqual(bytes);
  const old = readdirSync(archive, { recursive: true }).find(f => String(f).endsWith(".damaged")) as string;
  expect(readFileSync(join(archive, old))).toEqual(bad);
  expect(copy()).toMatchObject({ copied: 0, skipped: 1, failed: 0 });
});

test("when the server also lost the original, withdraw the verified receipt and leave the damaged local file alone", async () => {
  const { path, bytes } = await photo();
  const status = async () => (await (await srv.fetch("/api/status", { cookie })).json() as any).verifiedCopy;
  expect(await status()).toMatchObject({ n: 1 });
  const dir = join(srv.dir, "originals");
  const file = readdirSync(dir, { recursive: true }).find(f => String(f).includes(sha(bytes))) as string;
  rmSync(join(dir, file));
  const bad = Buffer.from(bytes); bad[0] ^= 1;
  writeFileSync(path, bad);
  expect(copy()).toMatchObject({ copied: 0, failed: 1 });
  expect(await status()).toEqual({ n: 0, last: null });
  expect(readFileSync(path)).toEqual(bad);
});

test("a full grant creates a portable restore point with both versions, note, empty folder and photo", async () => {
  const grant = await srv.fetch("/api/replicas/grants", { method:"POST", cookie, json:{device: mac.deviceId, selection:"library", enabled:true} });
  expect(grant.status).toBe(200);
  const post = async (path:string, json:any) => {
    const r=await srv.fetch(path,{method:"POST",cookie,json}); expect(r.status).toBe(200);return r.json() as any;
  };
  const b = Buffer.from("Day,Hours\nMon,3\n");
  const file = await (await srv.fetch("/api/upload/"+sha(b)+"?offset=0&total="+b.length+"&name=Plan.csv", { cookie, method: "PUT",body:b })).json() as any;
  const id = file.doc.id, first = (await (await srv.fetch("/api/edit/"+id+"/row",{cookie})).json() as any).items[0];
  const edit = await srv.fetch("/api/edit/"+id+"/w/"+id+"?size="+first.size+"&mtime="+first.mtime,{cookie,method:"POST",body:"Day,Hours\nMon,4\n"});
  expect(edit.status).toBe(200);
  const f = await post("/api/folders",{name:"Urlaub"});
  await post("/api/folders",{name:"Leer",parentId:f.id});
  await post("/api/notes",{md:"Bayern\n",folderId:f.id});
  const wav = Buffer.alloc(16044);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length-8,4); wav.write("WAVEfmt ",8); wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28);
  wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write("data",36); wav.writeUInt32LE(16000,40);
  const audio = await srv.fetch("/api/upload/"+sha(wav)+"?offset=0&total="+wav.length+"&name=Memo.wav&recorded=1", {cookie,method:"PUT",body:wav});
  expect(audio.status).toBe(200);
  const { bytes } = await photo(async item => {
    const album = await post("/api/albums",{name:"Seen"});
    await post("/api/albums/"+album.id+"/items",{ids:[item]});
  });
  expect(copy().snapshots).toBe(1);
  const snapshots = run("snapshots", "--dir",archive);
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0].files).toBe(5);
  const dest = join(srv.dir, "restored");
  const restore = () => run("restore","--dir",archive,"--point",snapshots[0].digest,"--to",dest);
  expect(restore()).toMatchObject({ restored:5 });
  expect(readFileSync(join(dest,"Plan.csv"),"utf8")).toBe("Day,Hours\nMon,4\n");
  expect(readFileSync(join(dest,"Urlaub/Bayern.md"),"utf8")).toBe("Bayern\n");
  expect(readdirSync(join(dest,"Urlaub/Leer"))).toEqual([]);
  expect(readFileSync(join(dest,"See.jpg"))).toEqual(bytes);
  const prev = readdirSync(join(dest,"Versionen",String(id)))[0];
  expect(readFileSync(join(dest,"Versionen",String(id),prev))).toEqual(b);
  expect(restore).toThrow();
  const fresh = await startServer();
  try {
    await seedSession(fresh);
    const recover = (...args:string[]) => Bun.spawnSync(["bun",join(import.meta.dir,"../../app/tools/restore-replica.ts"),
      "--from",dest,"--point",snapshots[0].digest,"--owner","1",...args],{env:fresh.env});
    const check = recover();
    expect(check.stderr.toString()).toBe("");
    expect(check.exitCode).toBe(0);
    const rows = (table:string) => fresh.db().query("SELECT * FROM "+table).all() as any[];
    expect(rows("doc")).toHaveLength(0);
    writeFileSync(join(dest,"Plan.csv"),"Day,Hours\nMon,9\n");
    expect(recover("--apply").exitCode).not.toBe(0);
    expect(rows("item")).toHaveLength(0);
    writeFileSync(join(dest,"Plan.csv"),"Day,Hours\nMon,4\n");
    const imported = recover("--apply");
    expect(imported.stderr.toString()).toBe("");
    expect(imported.exitCode).toBe(0);
    expect(rows("doc")).toHaveLength(3);
    expect(rows("album")[0].name).toBe("Seen");
    expect(rows("album_item")[0].item_id).toBe(rows("item")[0].id);
    const memo = rows("doc").find(d=>d.recorded);
    expect(readFileSync(join(fresh.dir,"originals",memo.orig_path))).toEqual(wav);
    const swept = Bun.spawnSync(["bun","-e","import {sweepNotes} from './server/docs'; sweepNotes()"],{cwd:join(import.meta.dir,"../../app"),env:fresh.env});
    expect(swept.exitCode).toBe(0);
    expect(rows("doc").find(d=>d.kind==="note").note).toBe("Bayern\n");
    expect(rows("folder")).toHaveLength(2);
    expect(rows("doc_version")[0].doc_id).toBe(id);
    expect(rows("auth_device")).toHaveLength(0);
    const orig = join(fresh.dir,"originals",rows("item")[0].orig_path);
    expect(readFileSync(orig)).toEqual(bytes);
    expect(recover("--apply").exitCode).not.toBe(0);
    writeFileSync(orig,"bad");
    expect(recover("--repair","--apply").exitCode).toBe(0);
    expect(readFileSync(orig)).toEqual(bytes);
  } finally { await fresh.stop(); }
});

test("a broken selection reports failure without starving the other grants",async()=>{
  const add=async (md:string)=>(await (await srv.fetch("/api/notes",{cookie,method:"POST",json:{md}})).json() as any).id;
  const a=await add("Erste\n"), b=await add("Zweite\n");
  for (const id of [a,b]) {
    const r=await srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device:mac.deviceId,selection:"doc:"+id,enabled:true}});
    expect(r.status).toBe(200);
  }
  const path=(srv.db().query("SELECT orig_path FROM doc WHERE id=?").get(a) as any).orig_path;
  rmSync(join(srv.dir,"originals",path));
  expect(copy).toThrow();
  expect(run("snapshots","--dir",archive).map((p:any)=>p.selection)).toEqual(["doc:"+b]);
});

test("a replacement Mac with no prior files can recover an older server copy alone", async () => {
  const key=crypto.randomUUID(), doc=join(srv.dir,"termin.bin");
  const grant=(device:number,selection:string)=>srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device,selection,enabled:true}});
  await grant(mac.deviceId,"publish");
  for (const version of ["before","after"]) {
    writeFileSync(doc,version);
    run("archive","--home",home,"--server",srv.origin,"--dir",archive,"--private",doc,"--id",key);
  }
  rmSync(doc);
  const history=await (await srv.fetch("/api/replicas/history?selection=private:"+key,{cookie})).json() as any[];
  const {token,deviceId}=await pairDevice(srv,cookie,"mac");
  const dest=join(srv.dir,"new-client"), fresh=join(srv.dir,"fresh-archive");
  mkdirSync(dest); mkdirSync(fresh); writeFileSync(join(dest,"token"),token,{mode:0o600});
  const oldest=history[1].digest;
  expect((await grant(deviceId,"saved:"+oldest)).status).toBe(200);
  expect(run("archive","--home",dest,"--server",srv.origin,"--dir",fresh).snapshots).toBe(1);
  expect(run("snapshots","--dir",fresh).map((p:any)=>p.digest)).toEqual([oldest]);
  const restored=join(srv.dir,"recovered");
  run("restore","--dir",fresh,"--point",oldest,"--to",restored);
  expect(readFileSync(join(restored,"termin.bin"),"utf8")).toBe("before");

  // The earlier selection must stay recoverable even after its original device is gone.
  const space=(srv.db().query("SELECT name FROM replica_space").get() as any).name;
  const path=(pool:string,h:string)=>join(srv.dir,"originals/.replicas",space,pool,h.slice(0,2),h);
  const block=path("source-"+mac.deviceId,sha(Buffer.from("before")));
  const index=path("indices",oldest);
  writeFileSync(block,"broken");
  rmSync(index);
  const app = join(import.meta.dir,"../../app");
  const audit=async()=>{
    const r=Bun.spawnSync([process.execPath,"-e","import {auditBatch} from './server/replicaAudit'; await auditBatch()"],{cwd:app,env:srv.env});
    expect(r.exitCode,r.stderr.toString()).toBe(0);
    return await (await srv.fetch("/api/replicas/health",{cookie})).json() as any;
  };
  expect(await audit()).toMatchObject({total:4,verified:2,missing:2});
  const repair=(...args:string[])=>Bun.spawnSync([process.execPath,join(app,"tools/restore-replica.ts"),
    "--from",restored,"--point",oldest,"--owner","1","--repair",...args],{env:srv.env});
  const dry=repair();
  expect(dry.exitCode,dry.stderr.toString()).toBe(0);
  expect(readFileSync(block,"utf8")).toBe("broken");
  expect(Bun.file(index).size).toBe(0);
  writeFileSync(join(restored,"termin.bin"),"broken");
  expect(repair("--apply").exitCode).not.toBe(0);
  expect(readFileSync(block,"utf8")).toBe("broken");
  writeFileSync(join(restored,"termin.bin"),"before");
  const result=repair("--apply");
  expect(result.exitCode,result.stderr.toString()).toBe(0);
  expect(readFileSync(block,"utf8")).toBe("before");
  expect(sha(readFileSync(index))).toBe(oldest);
  expect(await audit()).toMatchObject({total:4,verified:4,missing:0});
  expect(srv.db().query("SELECT digest FROM replica_head").get()).toEqual({digest:history[0].digest});
  expect((await srv.fetch("/api/replicas/index/"+history[0].digest,{token})).status).toBe(403);
});

test("Mac publishes a private recursive folder with arbitrary bytes, empty files, duplicates and two revisions", async () => {
  const grant = (selection:string) => srv.fetch("/api/replicas/grants", { method:"POST", cookie, json:{device: mac.deviceId, selection, enabled:true} });
  const dir=join(srv.dir, "Privat"), key=crypto.randomUUID();
  mkdirSync(join(dir,"Reisen","Leer"), {recursive:true});
  const file=join(dir,"Reisen/data.raw");
  const huge=Buffer.alloc((8 << 20) + 10, 23);
  writeFileSync(file,huge);
  writeFileSync(join(dir,"Kopie.raw"),huge);
  writeFileSync(join(dir,".leer"),"");
  const send = () => run("archive","--home",home,"--server",srv.origin,"--dir",archive,"--private",dir,"--id",key);
  expect(send).toThrow();
  expect((await grant("publish")).status).toBe(200);
  expect(send().published).toBe(1);
  expect((await grant("private:"+key)).status).toBe(200);
  expect(send().snapshots).toBe(1);
  writeFileSync(file,"changed");
  expect(send().snapshots).toBe(1);
  const pts=run("snapshots","--dir",archive);
  expect(pts).toHaveLength(2);
  for(const [i,p] of pts.entries()){
    const dest=join(srv.dir, "review-"+i);
    expect(run("restore","--dir",archive,"--point",p.digest,"--to",dest)).toMatchObject({restored:3});
    expect(readFileSync(join(dest,"Privat/Reisen/data.raw"))).toEqual(i===0?Buffer.from("changed"):huge);
    expect(readFileSync(join(dest,"Privat/Kopie.raw"))).toEqual(huge);
    expect(readFileSync(join(dest,"Privat/.leer")).length).toBe(0);
    expect(readdirSync(join(dest,"Privat/Reisen/Leer"))).toEqual([]);
    if (i===1) {
      const {name} = srv.db().query("SELECT name FROM replica_space").get() as any;
      const tail = huge.subarray(8<<20), hash = sha(tail);
      const target = join(srv.dir,"originals/.replicas",name,"source-"+mac.deviceId,hash.slice(0,2),hash);
      rmSync(target);
      const repair=(owner:string)=>Bun.spawnSync([process.execPath,join(import.meta.dir,"../../app/tools/restore-replica.ts"),
        "--from",dest,"--point",p.digest,"--owner",owner,"--repair","--apply"],{env:srv.env});
      srv.db().query("INSERT INTO owner (name, role, created_at) VALUES ('Test 2', 'member', ?)").run(Date.now());
      expect(repair("2").exitCode).not.toBe(0);
      const fixed=repair("1");
      expect(fixed.exitCode,fixed.stderr.toString()).toBe(0);
      expect(readFileSync(target)).toEqual(tail);
      expect(srv.db().query("SELECT count(*) AS n FROM private_block").get()).toEqual({n:3});
    }
  }
});

if (process.env.MONET_TEST_LARGE === "1") test("a sparse file beyond 8 GiB resumes without publishing a partial snapshot", async () => {
  const grant = (selection:string) => srv.fetch("/api/replicas/grants", {method:"POST",cookie,json:{device:mac.deviceId,selection,enabled:true}});
  expect((await grant("publish")).status).toBe(200);
  const big=join(srv.dir,"long.raw"), key=crypto.randomUUID(), size=8*1024**3+1234;
  writeFileSync(big,"start");
  truncateSync(big,size);
  const args=["archive","--home",home,"--server",srv.origin,"--dir",archive,"--private",big,"--id",key];
  mkdirSync(join(srv.dir,"originals"),{recursive:true});
  const p=Bun.spawn([cli,...args],{stdout:"ignore",stderr:"pipe"});
  const chunk=sha(Buffer.alloc(8<<20));
  const root=join(srv.dir,"originals");
  let have=false;
  for(let i=0;i<500 && p.exitCode==null;i++){
    await Bun.sleep(10);
    if(readdirSync(root,{recursive:true}).some(name=>String(name).endsWith(chunk))) { have=true; break; }
  }
  p.kill();
  await p.exited;
  expect(have).toBe(true);
  expect(srv.db().query("SELECT * FROM replica_head").all()).toHaveLength(0);
  expect(run(...args).published).toBe(1);
  expect((await grant("private:"+key)).status).toBe(200);
  expect(copy().snapshots).toBe(1);
  const [pt]=run("snapshots","--dir",archive);
  expect(pt.bytes).toBe(size);
  const blobs=readdirSync(join(archive,".monet/objects"),{recursive:true}).filter(s=>String(s).split("/").at(-1)?.length===64);
  expect(blobs).toHaveLength(3);
},180000);

test("a replacement disk at the same path loses all receipts and needs explicit adoption before anything is written",async()=>{
  await srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device:mac.deviceId,selection:"library",enabled:true}});
  await photo();
  const status=async ()=>(await (await srv.fetch("/api/status",{cookie})).json() as any).verifiedCopy.n;
  expect(await status()).toBe(1);
  rmSync(archive,{recursive:true});
  mkdirSync(archive);
  expect(copy).toThrow();
  expect(readdirSync(archive)).toEqual([]);
  expect(await status()).toBe(0);
  expect((await (await srv.fetch("/api/replicas/grants",{cookie})).json() as any)[0].verifiedAt).toBeNull();
  const again=run("archive","--home",home,"--server",srv.origin,"--dir",archive,"--adopt","yes");
  expect(again).toMatchObject({copied:1,failed:0,snapshots:1});
  expect(await status()).toBe(1);
});

test("offline checks report unreadable indexes and same-size damage without making a second copy", async()=>{
  await srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device:mac.deviceId,selection:"library",enabled:true}});
  await srv.fetch("/api/notes",{method:"POST",cookie,json:{md:"Erste\n"}});
  await srv.fetch("/api/notes",{method:"POST",cookie,json:{md:"Zweite\n"}});
  expect(copy().snapshots).toBe(1);
  const [pt]=run("snapshots","--dir",archive);
  const args=["verify","--dir",archive,"--point",pt.digest];
  const before = readdirSync(archive,{recursive:true}).sort();
  expect(run(...args)).toMatchObject({verified:2,failed:0,examples:[]});
  expect(readdirSync(archive,{recursive:true}).sort()).toEqual(before);
  const hash=sha(Buffer.from("Zweite\n"));
  const bad=join(archive,".monet/objects",hash.slice(0,2),hash);
  writeFileSync(bad,"anders\n");
  const result=Bun.spawnSync([cli,...args]);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout.toString())).toMatchObject({verified:1,failed:1,examples:["Zweite.md"]});
  expect(readFileSync(bad,"utf8")).toBe("anders\n");
  writeFileSync(join(archive,".monet/indices","1-"+sha(Buffer.from("extra"))+".json"),"broken");
  const list=Bun.spawnSync([cli,"snapshots","--dir",archive]);
  expect(JSON.parse(list.stdout.toString())).toEqual([pt]);
  expect(list.stderr.toString()).toContain("1");
  expect(list.stderr.toString()).toContain("nicht lesbar");
});

test("offline rescue selects exact files and folder descendants, leaving unrelated names and damage behind", async()=>{
  const grant=(selection:string)=>srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device:mac.deviceId,selection,enabled:true}});
  const key=crypto.randomUUID(), input=join(srv.dir,"Folder");
  mkdirSync(join(input,"A/Empty"),{recursive:true});
  mkdirSync(join(input,"AB"));
  writeFileSync(join(input,"A/One.txt"),"one");
  writeFileSync(join(input,"A/Two.txt"),"two");
  writeFileSync(join(input,"AB/Secret.txt"),"private");
  const send=()=>run("archive","--home",home,"--server",srv.origin,"--dir",archive,"--private",input,"--id",key);
  expect((await grant("publish")).status).toBe(200);
  expect(send().published).toBe(1);
  expect((await grant("private:"+key)).status).toBe(200);
  expect(send().snapshots).toBe(1);
  const [pt]=run("snapshots","--dir",archive);
  const args=["--dir",archive,"--point",pt.digest];
  const hash=sha(Buffer.from("private"));
  rmSync(join(archive,".monet/objects",hash.slice(0,2),hash));
  const paths=run("entries",...args);
  expect(paths).toContainEqual({path:"Folder/A/One.txt",kind:"file",bytes:3});
  expect(run("verify",...args,"--only","Folder/A")).toMatchObject({verified:2,failed:0});
  const dest=join(srv.dir,"one");
  for (const extra of [["--only","Folder/A/On"],["--only","Folder/../Folder/A"],["--only",""],["--only"],
    ["--oly","Folder/A/One.txt"],["--only","Folder/A","--only","Folder/AB"]]) {
    expect(()=>run("restore",...args,"--to",dest,...extra)).toThrow();
  }
  expect(run("restore",...args,"--to",dest,"--only","Folder/A/One.txt")).toMatchObject({restored:1});
  expect(readFileSync(join(dest,"Folder/A/One.txt"),"utf8")).toBe("one");
  expect(readdirSync(dest,{recursive:true}).sort()).toEqual(["Folder","Folder/A","Folder/A/One.txt"]);
  const dir=join(srv.dir,"group");
  expect(run("restore",...args,"--to",dir,"--only","Folder/A")).toMatchObject({restored:2});
  expect(readdirSync(join(dir,"Folder/A")).sort()).toEqual(["Empty","One.txt","Two.txt"]);
  expect(readdirSync(join(dir,"Folder"))).toEqual(["A"]);
});

test("corruption during offline recovery names the unavailable item and leaves no partial destination", async()=>{
  await srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device:mac.deviceId,selection:"library",enabled:true}});
  await srv.fetch("/api/notes",{method:"POST",cookie,json:{md:"Erste\n"}});
  await srv.fetch("/api/notes",{method:"POST",cookie,json:{md:"Fehlt\n"}});
  expect(copy().snapshots).toBe(1);
  const [pt]=run("snapshots","--dir",archive);
  const hash=sha(Buffer.from("Fehlt\n"));
  rmSync(join(archive,".monet/objects",hash.slice(0,2),hash));
  const dest=join(srv.dir,"recovered");
  expect(()=>run("restore","--dir",archive,"--point",pt.digest,"--to",dest)).toThrow("Fehlt.md");
  expect(readdirSync(srv.dir).some(name=>name.startsWith(".restore-")||name==="recovered")).toBe(false);
  expect(copy().snapshots).toBe(1);
  expect(run("restore","--dir",archive,"--point",pt.digest,"--to",dest).restored).toBe(2);
});

test("rehearse Photos and Drive, then match the original plans against a verified Mac restore",async()=>{
  const base = join(srv.dir,"example");
  const pics = join(base,"Google Fotos"), album = join(pics,"Venedig"), year = join(pics,"Fotos von 2023");
  const drive = join(base,"Drive");
  for (const dir of [album,year,join(drive,"Studium")]) mkdirSync(dir,{recursive:true});
  const file = join(album,"Kanal.jpg");
  expect(Bun.spawnSync(["vips","black",file,"64","48"]).exitCode).toBe(0);
  writeFileSync(join(year,"Kanal.jpg"), readFileSync(file));
  writeFileSync(file+".supplemental-metadata.json",JSON.stringify({title:"Kanal.jpg",
    photoTakenTime:{timestamp:"1680000000"},geoData:{latitude:45.44,longitude:12.33}}));
  writeFileSync(join(drive,"Studium/Plan.csv"),"Tag,Wert\nMo,2\n");
  writeFileSync(join(drive,"Tabelle.gsheet"),"never sent");
  const call = (tool:string,...args:string[]) => Bun.spawnSync([process.execPath,join(import.meta.dir,"../../app/tools",tool+".ts"),...args],
    {env:{...srv.env,MONET_ORIGIN:srv.origin,MONET_SESSION:cookie}});
  const ok = (result:ReturnType<typeof call>) => expect(result.exitCode,result.stderr.toString()+result.stdout.toString()).toBe(0);
  const review = (type:string) => join(base,type+".json");
  for (const [type,path] of [["drive",drive],["takeout",pics]]) {
    ok(call("import-"+type,path,"--plan",review(type)));
    ok(call("import-"+type,path,"--reviewed",review(type),"--dry-run"));
  }
  expect(srv.db().query("SELECT id FROM item UNION SELECT id FROM doc").all()).toEqual([]);
  ok(call("import-takeout",pics,"--reviewed",review("takeout")));
  ok(call("import-drive",drive,"--reviewed",review("drive"),"--keep-existing"));
  const grant = await srv.fetch("/api/replicas/grants", {method:"POST",cookie,json:{device:mac.deviceId,selection:"library",enabled:true}});
  expect(grant.status).toBe(200);
  expect(copy().snapshots).toBe(1);
  const digest = run("snapshots","--dir",archive)[0].digest;
  const dest = join(base,"out");
  expect(run("restore","--dir",archive,"--point",digest,"--to",dest)).toMatchObject({restored:2});
  const verify = (type:string,point=digest) => call("verify-import","--plan",review(type),"--from",dest,"--point",point);
  const photos = verify("takeout"), docs = verify("drive");
  ok(photos); ok(docs);
  expect(JSON.parse(photos.stdout.toString())).toMatchObject({paths:2,unique:1,matched:2,issues:[]});
  expect(JSON.parse(docs.stdout.toString())).toMatchObject({paths:1,matched:1,skipped:{export:1},issues:[]});
  const index = JSON.parse(readFileSync(join(dest,".monet-"+digest+".json"),"utf8"));
  expect(index.entries.find((e:any)=>e.kind==="item").meta).toMatchObject({taken_at:1680000000000,lat:45.44,lon:12.33});
  const different = structuredClone(index);
  const meta = different.entries.find((e:any)=>e.kind==="item").meta;
  meta.taken_at += 3600000;
  meta.lat += 0.00055;
  const shifted = Buffer.from(JSON.stringify(different)), shiftHash = sha(shifted);
  writeFileSync(join(dest,"Monet-"+shiftHash+".json"),shifted);
  const mismatch = verify("takeout",shiftHash);
  expect(mismatch.exitCode).toBe(1);
  expect(JSON.parse(mismatch.stdout.toString()).issues).toEqual([
    {path:"Venedig/Kanal.jpg",reason:"date"},
    {path:"Venedig/Kanal.jpg",reason:"location"},
  ]);
  expect(mismatch.stdout.toString()).not.toContain("45.44");
  index.albums[0].items=[];
  const data = Buffer.from(JSON.stringify(index)), altered = sha(data);
  writeFileSync(join(dest,"Monet-"+altered+".json"),data);
  const lost = verify("takeout",altered);
  expect(lost.exitCode).toBe(1);
  expect(JSON.parse(lost.stdout.toString()).issues).toContainEqual({path:"Venedig/Kanal.jpg",reason:"album"});
  writeFileSync(join(dest,"Studium/Plan.csv"),"Tag,Wert\nMo,8\n");
  const changed = verify("drive");
  expect(changed.exitCode).toBe(1);
  expect(JSON.parse(changed.stdout.toString()).issues).toContainEqual({path:"Studium/Plan.csv",reason:"damaged"});
});

test("Mac checks selection space before downloading and reports the shortfall without confirming a point",async()=>{
  const entry=(id:number,bytes:number)=>({key:"doc:"+id,kind:"doc",bytes,mtime:1,path:["file-"+id],sha256:sha(Buffer.from("file"+id))});
  const index=Buffer.from(JSON.stringify({version:1,space:crypto.randomUUID(),selection:"library",label:"Test",entries:[entry(1,5),entry(2,2**49)]}));
  const point={selection:"library",digest:sha(index),label:"Test",created:1,bytes:5+2**49,files:2};
  let requests=0, failed=false;
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const path=new URL(req.url).pathname;
    if(path.endsWith("/plans"))return Response.json({selections:["library"],publish:false});
    if(path.endsWith("/prepare"))return Response.json(point);
    if(path.includes("/index/"))return new Response(index);
    if(path.includes("/data/"))requests++;
    if(path.endsWith("/verified")){
      failed=(await req.json() as any).ok===false;
      return Response.json({ok:true});
    }
    return new Response("unexpected",{status:404});
  }});
  try {
    const p=Bun.spawn([cli,"archive","--home",home,"--dir",archive,"--server",server.url.origin,"--photos","no"],{stderr:"pipe"});
    const err=await new Response(p.stderr).text();
    expect(await p.exited).not.toBe(0);
    expect(requests).toBe(0);
    expect(failed).toBe(true);
    expect(err).toContain("Platz");
    expect(run("snapshots","--dir",archive)).toHaveLength(0);
  } finally {server.stop(true)}
});

test("Mac resumes a partial download and retries a lost receipt without downloading again",async()=>{
  const chunk=8<<20, content=Buffer.alloc(chunk+11,21), doc=sha(content);
  const entry={key:"doc:1",kind:"doc",bytes:content.length,mtime:1000000000000,path:["offline.raw"],sha256:doc};
  const index=Buffer.from(JSON.stringify({version:1,space:crypto.randomUUID(),selection:"library",label:"Test",entries:[entry]}));
  const point={selection:"library",digest:sha(index),label:"Test",created:123,bytes:content.length,files:1};
  const ranges:string[]=[], confirmations:boolean[]=[];
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const path=new URL(req.url).pathname;
    if(path.endsWith("/plans"))return Response.json({selections:["library"],publish:false});
    if(path.endsWith("/prepare"))return Response.json(point);
    if(path.includes("/index/"))return new Response(index);
    if(path.includes("/data/")){
      const range=req.headers.get("Range")!;
      ranges.push(range);
      if(ranges.length===2)return new Response("interrupted",{status:503});
      const [start,last]=range.slice(6).split("-").map(Number);
      return new Response(content.subarray(start,last+1),{status:206,headers:{"Content-Range":`bytes ${start}-${last}/${content.length}`}});
    }
    if(path.endsWith("/verified")){
      confirmations.push((await req.json() as any).ok);
      if(confirmations.length===2)return new Response("receipt lost",{status:503});
      return Response.json({ok:true});
    }
    return new Response("unexpected",{status:404});
  }});
  const receive=async()=>Bun.spawn([cli,"archive","--home",home,"--dir",archive,"--server",server.url.origin,
    "--photos","no"],{stdout:"ignore",stderr:"ignore"}).exited;
  try {
    expect(await receive()).toBe(1);
    expect(run("snapshots","--dir",archive)).toHaveLength(0);
    expect(await receive()).toBe(1);
    expect(run("snapshots","--dir",archive)).toHaveLength(1);
    expect(await receive()).toBe(0);
    expect(confirmations).toEqual([false,true,true]);
    expect(ranges).toEqual(["bytes=0-8388607","bytes=8388608-8388618","bytes=8388608-8388618"]);
  } finally {server.stop(true)}
  const out=join(srv.dir,"checked-offline");
  expect(run("restore","--dir",archive,"--point",point.digest,"--to",out)).toEqual({restored:1});
  expect(sha(readFileSync(join(out,"offline.raw")))).toBe(doc);
});

test("a private source edited mid-transfer never advances its head",async()=>{
  const selection=crypto.randomUUID(), file=join(srv.dir,"source.bin");
  const grant=await srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device:mac.deviceId,selection:"publish",enabled:true}});
  expect(grant.status).toBe(200);
  const args=["archive","--home",home,"--dir",archive,"--private",file,"--id",selection,"--photos","no"];
  writeFileSync(file,"stable");
  expect(run(...args,"--server",srv.origin).published).toBe(1);
  const head=()=>srv.db().query("SELECT digest FROM replica_head").get();
  const prior=head();
  writeFileSync(file,"before");
  let changed=false;
  const proxy=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const path=new URL(req.url).pathname;
    if(path.endsWith("/need") && !changed) {
      writeFileSync(file,"edited");
      changed=true;
    }
    const body=req.method==="GET"?undefined:await req.arrayBuffer();
    return srv.fetch(path,{method:req.method,token:mac.token,body});
  }});
  try {
    const p=Bun.spawn([cli,...args,"--server",proxy.url.origin],{stderr:"pipe",stdout:"ignore"});
    const err=await new Response(p.stderr).text();
    expect(await p.exited).toBe(1);
    expect(changed).toBe(true);
    expect(err).toContain("Quelle hat sich geändert");
    expect(head()).toEqual(prior);
  } finally {proxy.stop(true)}
  expect(run(...args,"--server",srv.origin).published).toBe(1);
  expect(head()).not.toEqual(prior);
});

test("Mac never follows a redirect while sending a private block",async()=>{
  const file=join(srv.dir,"source.bin");
  writeFileSync(file,"disposable");
  let redirects=0,unexpected=0;
  const other=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){
    unexpected++;
    return new Response(null,{status:403});
  }});
  const first=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const path=new URL(req.url).pathname;
    if(path.endsWith("/plans")) return Response.json({publish:true,selections:[]});
    if(path.endsWith("/need")) return Response.json({missing:(await req.json()).hashes});
    if(path.includes("/block/")) {
      await req.arrayBuffer();
      redirects++;
      return Response.redirect(other.url.origin+"/moved",307);
    }
    return new Response(null,{status:403});
  }});
  try {
    const p=Bun.spawn([cli,"archive","--home",home,"--dir",archive,"--private",file,
      "--id",crypto.randomUUID(),"--photos","no","--server",first.url.origin],{stderr:"pipe",stdout:"ignore"});
    expect(await p.exited).toBe(1);
    expect(redirects).toBe(1);
    expect(unexpected).toBe(0);
  } finally {first.stop(true);other.stop(true)}
});

test("Mac restores distinct case, Unicode and portable names published by a case-sensitive device",async()=>{
  const {deviceId,token}=await pairDevice(srv,cookie,"android"), selection="private:"+crypto.randomUUID();
  const allow=(device:number,selection:string)=>srv.fetch("/api/replicas/grants",{method:"POST",cookie,json:{device,selection,enabled:true}});
  expect((await allow(deviceId,"publish")).status).toBe(200);
  const entries:any[]=[{path:["Box"],kind:"folder",bytes:0,mtime:1000000000}];
  const names=["A.txt","a.txt","Cafe\u0301.txt","Café.txt","Plan:neu?.txt","Plan_neu_.txt","Plan_neu_ (2).txt"];
  for(const name of names) {
    const body=Buffer.from(name), sha256=sha(body), bytes=body.length;
    expect((await srv.fetch("/api/replicas/block/"+sha256,{method:"PUT",token,body})).ok).toBe(true);
    entries.push({path:["Box",name],kind:"file",sha256,bytes,blocks:[{sha256,bytes}],mtime:1000000000});
  }
  const p=await srv.fetch("/api/replicas/publish",{method:"POST",token,json:{selection,label:"Box",entries}});
  expect(p.ok).toBe(true);
  const {digest}=await p.json() as any;
  expect((await allow(mac.deviceId,selection)).status).toBe(200);
  expect(copy().snapshots).toBe(1);
  const dest=join(srv.dir,"rescue");
  expect(run("restore","--dir",archive,"--point",digest,"--to",dest).restored).toBe(names.length);
  expect(readFileSync(join(dest,"Box/Plan_neu_ (3).txt"),"utf8")).toBe("Plan:neu?.txt");
  const manifest=JSON.parse(readFileSync(join(dest,".monet-"+digest+".json"),"utf8"));
  for (const name of names) {
    const item=manifest.entries.find((r:any)=>r.key==="Box/"+name);
    expect(readFileSync(join(dest,...item.path),"utf8")).toBe(name);
  }
});
