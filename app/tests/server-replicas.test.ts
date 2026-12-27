import { afterEach, beforeEach, expect, test } from "bun:test";
import { pairDevice, seedSession, startServer, type Srv } from "./helpers";

let srv: Srv, cookie: string, phone: Awaited<ReturnType<typeof pairDevice>>;
const get = (path: string, token = phone.token) => srv.fetch("/api/replicas/" + path, { token });
const set = (device: number, selection: string, enabled: boolean) => srv.fetch("/api/replicas/grants", {
  method: "POST", cookie, json: { device, selection, enabled },
});
const post = (path: string, json: any, token = phone.token) => srv.fetch("/api/replicas/" + path, { method: "POST", token, json });
const data = async (r: Response) => { expect(r.status).toBe(200); return r.json() as Promise<any>; };

beforeEach(async () => {
  srv = await startServer();
  cookie = await seedSession(srv);
  phone = await pairDevice(srv, cookie, "android");
});
afterEach(async () => { await srv.stop(); });

test("only the owner can explicitly allow a destination, and withdrawing it is immediate", async () => {
  const assistant = await pairDevice(srv, cookie, "babelfisch");
  expect(await data(await get("plans"))).toEqual({ device: phone.deviceId, selections: [], publish: false });
  expect((await post("grants", { device: phone.deviceId, selection: "library", enabled: true })).status).toBe(403);
  expect((await set(assistant.deviceId, "library", true)).status).toBe(404);
  expect((await get("plans", assistant.token)).status).toBe(403);
  expect((await set(phone.deviceId, "folder:999", true)).status).toBe(404);
  await data(await set(phone.deviceId, "library", true));
  expect(await data(await get("plans"))).toEqual({ device: phone.deviceId, selections: ["library"], publish: false });
  await data(await set(phone.deviceId, "library", false));
  expect((await data(await get("plans"))).selections).toEqual([]);
});

const create = (path: string, json: any) => srv.fetch("/api/" + path, { method: "POST", cookie, json }).then(data);
const digest = (bytes: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

test("a folder snapshot stays fixed while a file changes, includes empty folders and excludes unselected bytes", async () => {
  const parent = await create("folders", { name: "Sommer" });
  await create("folders", { name: "Leer", parentId: parent.id });
  const doc = await create("notes", { md: "Alte Fassung\n", folderId: parent.id });
  await create("notes", { md: "Privat\n" });
  const selection = "folder:" + parent.id;
  expect((await post("prepare", { selection })).status).toBe(403);
  await data(await set(phone.deviceId, selection, true));
  const point = await data(await post("prepare", { selection }));
  const r = await srv.fetch("/api/notes/" + doc.id, { method: "PUT", cookie, json: { md: "Neue Fassung\n", mtime: doc.modifiedAt } });
  expect(r.status).toBe(200);
  const bytes = await (await get("index/" + point.digest)).text();
  expect(digest(bytes)).toBe(point.digest);
  const index = JSON.parse(bytes);
  expect(index.entries.map((e: any) => e.path.join("/")).sort()).toEqual(["Sommer", "Sommer/Alte Fassung.md", "Sommer/Leer"]);
  const blob = "data/" + point.digest + "/" + digest("Alte Fassung\n");
  expect(await (await get(blob)).text()).toBe("Alte Fassung\n");
  expect((await get("data/" + point.digest + "/" + digest("Privat\n"))).status).toBe(404);
  await data(await post("verified", { selection, digest: point.digest, ok:true }));
  expect((await data(await srv.fetch("/api/replicas/grants", { cookie })))[0].verifiedAt).toBeGreaterThan(0);
  await data(await set(phone.deviceId, selection, false));
  expect((await get(blob)).status).toBe(403);
  expect((await get("index/" + point.digest)).status).toBe(403);
});

test("private blocks are resumable, owner-granted and usable only in a complete snapshot", async () => {
  const mac = await pairDevice(srv, cookie, "mac");
  const selection = "private:" + crypto.randomUUID();
  const content = Buffer.from([9,0,1,7,0,3]), sha256 = digest(content);
  const put = (b: Uint8Array) => srv.fetch("/api/replicas/block/" + sha256, { method:"PUT", token:phone.token, body:b });
  expect((await put(content)).status).toBe(403);
  await data(await set(phone.deviceId,"publish",true));
  expect((await put(new Uint8Array([0]))).status).toBe(422);
  const f = { kind:"file", mtime:123, path:["Banking","foo.unknown"], bytes:content.length, sha256, blocks:[{sha256,bytes:content.length}] };
  const dir = { kind:"folder",mtime:1,path:["Banking"],bytes:0 };
  const empty = { ...f, path:["Banking","empty"],bytes:0,sha256:digest(""),blocks:[] };
  const publish = (entries:any[]) => post("publish", {selection, label:"Banking", entries});
  expect((await publish([dir,f])).status).toBe(409);
  expect((await put(content)).status).toBe(200);
  expect(await data(await post("need", {hashes:[sha256]}))).toEqual({missing:[]});
  expect((await publish([dir,{...f,path:["..","foo"]}])).status).toBe(400);
  const saved = await data(await publish([dir,f,empty]));
  expect(saved).toMatchObject({selection,files:2,bytes:6});
  expect((await data(await publish([dir,f,empty]))).digest).toBe(saved.digest);
  expect((await publish([dir])).status).toBe(409);
  expect((await get("index/" + saved.digest,mac.token)).status).toBe(403);
  expect(JSON.stringify(await data(await srv.fetch("/api/folders/0",{cookie})))).not.toContain("Banking");
  await data(await set(mac.deviceId,selection,true));
  const read = await data(await post("prepare",{selection},mac.token));
  expect(read.digest).toBe(saved.digest);
  expect(new Uint8Array(await (await get("data/"+read.digest+"/"+sha256,mac.token)).arrayBuffer())).toEqual(new Uint8Array(content));
});

test("a new receiver can recover exactly one earlier private version without access to the current or future files",async()=>{
  const mac=await pairDevice(srv,cookie,"mac"), selection="private:"+crypto.randomUUID();
  await data(await set(phone.deviceId,"publish",true));
  async function send(s:string) {
    const sha256=digest(s),bytes=s.length;
    await data(await srv.fetch("/api/replicas/block/"+sha256,{method:"PUT",token:phone.token,body:Buffer.from(s)}));
    const entries=[{kind:"file",path:["Buch.txt"],mtime:1,bytes,sha256,blocks:[{sha256,bytes}]}];
    return data(await post("publish",{selection,label:"Buch.txt",entries}));
  }
  const first=await send("first"), last=await send("last");
  const options="/api/replicas/history?selection="+selection;
  expect((await get("history?selection="+selection,mac.token)).status).toBe(403);
  const history=await data(await srv.fetch(options,{cookie}));
  expect(history.map((h:any)=>h.digest)).toEqual([last.digest,first.digest]);
  const key="saved:"+first.digest;
  expect((await post("prepare",{selection:key},mac.token)).status).toBe(403);
  expect((await set(mac.deviceId,"saved:"+digest("unknown"),true)).status).toBe(404);
  await data(await set(mac.deviceId,key,true));
  expect(await data(await get("plans",mac.token))).toEqual({device:mac.deviceId,selections:[key],publish:false});
  expect((await data(await post("prepare",{selection:key},mac.token))).digest).toBe(first.digest);
  expect(await (await get("data/"+first.digest+"/"+digest("first"),mac.token)).text()).toBe("first");
  expect((await get("data/"+first.digest+"/"+digest("last"),mac.token)).status).toBe(404);
  expect((await get("index/"+last.digest,mac.token)).status).toBe(403);
  await data(await post("verified",{digest:first.digest,selection:key,ok:true},mac.token));
  await send("another");
  expect((await data(await post("prepare",{selection:key},mac.token))).digest).toBe(first.digest);
  expect((await data(await srv.fetch("/api/replicas/preview?selection="+key+"&device="+mac.deviceId,{cookie}))).current).toBe(true);
  const check = (scope:string) => srv.fetch("/api/replicas/preview?selection="+scope+"&device="+mac.deviceId,{cookie}).then(data);
  expect((await check(key)).coverage).toMatchObject({without:0,one:1,several:0});
  expect((await check(selection)).coverage).toMatchObject({without:1,one:0,several:0});
  await data(await set(mac.deviceId,key,false));
  expect((await get("index/"+first.digest,mac.token)).status).toBe(403);
  await data(await set(phone.deviceId,"library",true));
  const other=await data(await post("prepare",{selection:"library"}));
  expect((await set(mac.deviceId,"saved:"+other.digest,true)).status).toBe(404);
});

test("device settings list only the owner's choices and summary. A browser cannot confirm a Mac copy",async()=>{
  const dir=await create("folders",{name:"Bilder"});
  const options=await data(await srv.fetch("/api/replicas/options?kind=folder&q=Bil",{cookie}));
  expect(options).toContainEqual({selection:"folder:"+dir.id,label:"Bilder"});
  expect((await get("options?kind=folder")).status).toBe(403);
  expect((await srv.fetch("/api/export/checks",{cookie,method:"POST",json:{checks:[]}})).status).toBe(403);
  expect((await srv.fetch("/api/export/checks",{token:phone.token,method:"POST",json:{checks:[]}})).status).toBe(403);
  await data(await set(phone.deviceId,"folder:"+dir.id,true));
  const grants=await data(await srv.fetch("/api/replicas/grants",{cookie}));
  expect(grants[0]).toMatchObject({label:"Bilder",device:phone.deviceId,verifiedAt:null});
  await srv.fetch("/api/folders/"+dir.id,{cookie,method:"DELETE"});
  expect((await data(await get("plans"))).selections).toEqual([]);
});

test("a sender can repair damaged blocks and the same-sized index without moving a private restore point", async () => {
  const b = Buffer.from("back me up"), sha256 = digest(b), selection = "private:" + crypto.randomUUID();
  await data(await set(phone.deviceId,"publish",true));
  const put = () => srv.fetch("/api/replicas/block/" + sha256, { method:"PUT", token:phone.token, body:b }).then(data);
  const files = [{ kind:"file", path:["test"], bytes:b.length, mtime:1, sha256, blocks:[{sha256,bytes:b.length}] }];
  const send = () => post("publish", {selection,label:"test",entries:files}).then(data);
  await put();
  const saved = await send();
  const space = (srv.db().query("SELECT name FROM replica_space").get() as any).name;
  const path = (pool:string,h:string) => [srv.dir,"originals",".replicas",space,pool,h.slice(0,2),h].join("/");
  const idx = path("indices",saved.digest);
  await Bun.write(idx,Buffer.alloc(Bun.file(idx).size));
  await Bun.write(path("source-"+phone.deviceId,sha256),Buffer.alloc(b.length));
  expect(await data(await post("need",{hashes:[sha256]}))).toEqual({missing:[sha256]});
  await put();
  expect((await send()).digest).toBe(saved.digest);
  expect(digest(await Bun.file(idx).text())).toBe(saved.digest);
});

test("size estimates use verified revisions on that device and an inherited folder rule", async () => {
  const parent = await create("folders",{name:"Intern"});
  const md = "Preis\n";
  const doc = await create("notes",{md,folderId:parent.id});
  const sel = "doc:"+doc.id, folder = "folder:"+parent.id;
  const preview = (device:number, selection=sel) => srv.fetch("/api/replicas/preview?selection="+selection+"&device="+device,{cookie});
  const phoneId=phone.deviceId;
  expect(await data(await preview(phoneId))).toMatchObject({label:"Preis.md",files:1,bytes:6,extra:6,rules:[]});
  expect((await preview(987)).status).toBe(404);
  await data(await set(phoneId,folder,true));
  const point=await data(await post("prepare",{selection:folder}));
  await data(await post("verified",{digest:point.digest,selection:folder,ok:true}));
  expect(await data(await preview(phoneId))).toMatchObject({extra:0,rules:[folder]});
  expect(await data(await preview(phoneId,folder))).toMatchObject({current:true});
  const mac=await pairDevice(srv,cookie,"mac");
  expect(await data(await preview(mac.deviceId))).toMatchObject({extra:6,rules:[]});
  await data(await srv.fetch("/api/notes/"+doc.id,{method:"PUT",cookie,json:{md:"Einkauf\n",mtime:doc.modifiedAt}}));
  expect(await data(await preview(phoneId))).toMatchObject({extra:8});
  expect(await data(await preview(phoneId,folder))).toMatchObject({current:false});
})

test("an interrupted newer copy keeps the earlier receipt as history without claiming success",async()=>{
  const selection="library";
  await create("notes",{md:"Eins\n"});
  await data(await set(phone.deviceId,selection,true));
  const prepare=async()=>data(await post("prepare",{selection}));
  const status=async()=>(await data(await srv.fetch("/api/replicas/grants",{cookie})))[0];
  const confirm=(digest:string,ok:unknown)=>post("verified",{selection,digest,ok});
  const first=await prepare();
  for (const ok of [undefined,null,"false",1]) expect((await confirm(first.digest,ok)).status).toBe(400);
  expect((await status()).verifiedAt).toBeNull();
  await data(await confirm(first.digest,true));
  const checked=(await status()).verifiedAt;
  expect(checked).toBeGreaterThan(0);
  await create("notes",{md:"Zwei\n"});
  const next=await prepare();
  expect(next.digest).not.toBe(first.digest);
  await data(await confirm(next.digest,false));
  expect(await status()).toMatchObject({digest:first.digest,verifiedAt:checked,pending:next.digest,failedAt:expect.any(Number)});
  expect((await confirm(first.digest,true)).status).toBe(409);
  await data(await confirm(next.digest,true));
  await data(await confirm(next.digest,true)); // client never received the first reply
  expect(await status()).toMatchObject({digest:next.digest,failedAt:null});
  await data(await confirm(next.digest,false));
  expect(await status()).toMatchObject({verifiedAt:null,failedAt:expect.any(Number)});
});

test("household switching, another native device and the assistant cannot enumerate, read or publish into a private source",async()=>{
  const selection="private:"+crypto.randomUUID();
  await data(await set(phone.deviceId,"publish",true));
  const entries=[{kind:"file",path:["Bankbeleg.raw"],mtime:1,bytes:0,sha256:digest(""),blocks:[]}];
  const payload={selection,label:"Bankbeleg.raw",entries};
  const point=await data(await post("publish",payload));
  const other=await seedSession(srv);
  const db=srv.db();
  db.query("INSERT INTO owner (name,created_at) VALUES ('Other',0)").run();
  db.query("UPDATE auth_session SET account_id=2 WHERE hash=?").run(digest(other));
  const mac=await pairDevice(srv,other,"mac");
  const x={cookie:other,headers:{"x-monet-of":"1"}};
  expect(await data(await srv.fetch("/api/replicas/options?kind=private",x))).toEqual([]);
  expect(await data(await srv.fetch("/api/replicas/history?selection="+selection,x))).toEqual([]);
  expect((await set(mac.deviceId,"saved:"+point.digest,true)).status).toBe(404);
  expect(await data(await srv.fetch("/api/replicas/grants",x))).toEqual([]);
  expect((await srv.fetch("/api/replicas/grants",{method:"POST",...x,json:{device:mac.deviceId,selection,enabled:true}})).status).toBe(404);
  expect((await set(mac.deviceId,selection,true)).status).toBe(404);
  expect((await get("index/"+point.digest,mac.token)).status).toBe(403);
  const mac2=await pairDevice(srv,cookie,"mac");
  await data(await set(mac2.deviceId,"publish",true));
  expect((await post("publish",payload,mac2.token)).status).toBe(403);
  const assistant=await pairDevice(srv,cookie,"babelfisch");
  const search=await data(await srv.fetch("/api/babelfisch/read",{method:"POST",token:assistant.token,json:{action:"search",query:"Bankbeleg"}}));
  expect(search.items ?? []).toHaveLength(0);
  expect((await get("index/"+point.digest,assistant.token)).status).toBe(403);
  expect((await get("options?kind=private",assistant.token)).status).toBe(403);
});

test("a server audit detects a same-sized damaged original and can report a clean recheck",async()=>{
  const doc = await create("notes",{md:"Daten\n"});
  const path = srv.dir+"/originals/"+(srv.db().query("SELECT orig_path FROM doc").get() as any).orig_path;
  const scan = async () => {
    const p=Bun.spawn(["bun","-e","import {auditBatch} from './server/replicaAudit'; await auditBatch()"],
      {cwd:import.meta.dir+"/..",env:srv.env,stderr:"pipe"});
    expect(await p.exited).toBe(0);
    return data(await srv.fetch("/api/replicas/health",{cookie}));
  };
  expect((await get("health")).status).toBe(403);
  await Bun.write(path,"DDten\n");
  expect(await scan()).toMatchObject({verified:0,missing:1,total:1,issues:["doc:"+doc.id]});
  await Bun.write(path,"Daten\n");
  srv.db().exec("UPDATE original_check SET checked_at=0");
  expect(await scan()).toMatchObject({verified:1,missing:0,total:1,issues:[]});
});

test("coverage counts file revisions once per active device and separates exact snapshots from matching bytes",async()=>{
  const mac=await pairDevice(srv,cookie,"mac");
  const a=await create("notes",{md:"Eins\n"}), b=await create("notes",{md:"Zwei\n"});
  const preview=async(selection="library")=>data(await srv.fetch("/api/replicas/preview?selection="+selection+"&device="+phone.deviceId,{cookie}));
  const replica=async (d:typeof phone,selection:string)=>{
    await data(await set(d.deviceId,selection,true));
    const point=await data(await post("prepare",{selection},d.token));
    await data(await post("verified",{digest:point.digest,selection,ok:true},d.token));
  };
  const doc="doc:"+a.id;
  expect((await preview()).coverage).toMatchObject({without:2,one:0,several:0,sample:["Eins.md","Zwei.md"]});
  await replica(mac,"library");
  await replica(mac,doc);
  expect((await preview()).coverage).toMatchObject({without:0,one:2,several:0});
  await replica(phone,doc);
  expect((await preview()).coverage).toEqual({without:0,one:1,several:1,sample:[],devices:[
    {device:phone.deviceId,files:1,current:false},{device:mac.deviceId,files:2,current:true},
  ]});
  expect((await preview(doc)).coverage).toMatchObject({one:0,several:1});
  await replica(phone,"doc:"+b.id);
  expect((await preview()).coverage.devices[0]).toEqual({device:phone.deviceId,files:2,current:false});
  srv.db().query("UPDATE replica_grant SET verified_at=1 WHERE device_id=? AND selection=?").run(phone.deviceId,doc);
  await data(await set(mac.deviceId,doc,false));
  srv.db().query("UPDATE auth_device SET revoked_at=1 WHERE id=?").run(mac.deviceId);
  expect((await preview()).coverage).toEqual({without:1,one:1,several:0,sample:["Eins.md"],
    devices:[{device:phone.deviceId,files:1,current:false}]});
  expect((await get("preview?device="+phone.deviceId+"&selection=library")).status).toBe(403);
});

test("long Unicode and reserved path names stay recoverable without changing original metadata",async()=>{
  const long="旅".repeat(98), a=long+"?長", b=long+"*旅";
  await create("folders",{name:a});
  await create("folders",{name:b});
  await create("folders",{name:"Wo:hin*?..."});
  const selection="library";
  await data(await set(phone.deviceId,selection,true));
  const point=await data(await post("prepare",{selection}));
  const index=await data(await get("index/"+point.digest));
  const names=index.entries.map((e:any)=>e.path[0]);
  expect(names.every((n:string)=>Buffer.byteLength(n)<=255)).toBe(true);
  expect(new Set(names).size).toBe(3);
  expect(names.every((n:string)=>!/[?*:<>|"]|[. ]$/.test(n))).toBe(true);
  expect(index.entries.map((e:any)=>e.meta.name)).toEqual([a,b,"Wo:hin*?..."]);
});

test("a large selection yields to other work and rechecks access before exposing a restore point",async()=>{
  await data(await set(phone.deviceId,"library",true));
  const child = Bun.spawn([process.execPath,"-e",`
    import {db} from "./server/db";
    import {prepare,grant} from "./server/replicas";
    import {mkdirSync,writeFileSync} from "node:fs";
    const dir=process.env.MONET_ORIGINALS;
    mkdirSync(dir,{recursive:true});
    const add=db.query("INSERT INTO doc(owner_id,sha256,kind,format,mime,bytes,title,modified_at,uploaded_at,source,orig_path,state) VALUES(1,?,'doc','txt','text/plain',?,?,1,1,'web',?,'ok')");
    db.transaction(()=>{
      for(let i=0;i<512;i++){
        const s="document-"+i;
        writeFileSync(dir+"/"+s,s);
        add.run(new Bun.CryptoHasher("sha256").update(s).digest("hex"),s.length,s,s);
      }
    })();
    const device=${phone.deviceId};
    const request=prepare({owner:1,deviceId:device,kind:"device",viaBearer:true,scopes:new Set(["upload"])},"library");
    grant(1,{device,selection:"library",enabled:false});
    try { await request; console.log("leaked"); }
    catch (e) { console.log(e.status); }
  `],{cwd:import.meta.dir+"/..",env:srv.env,stderr:"pipe",stdout:"pipe"});
  const [out,err]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text()]);
  expect(await child.exited,err).toBe(0);
  expect(out.trim()).toBe("403");
  expect(srv.db().query("SELECT * FROM replica_point").all()).toEqual([]);
  expect((await data(await get("plans"))).selections).toEqual([]);
});

test("freeing space verifies live originals again, regardless of earlier checks or upload deduplication",async()=>{
  const db=srv.db(), original=srv.dir+"/originals/";
  db.query("INSERT INTO owner (name,created_at) VALUES ('Other',0)").run();
  const add=db.query(`INSERT INTO item(owner_id,sha256,kind,mime,ext,bytes,taken_at,taken_src,day,source,uploaded_at,orig_path,thumbs_ok,deleted_at)
    VALUES(?,?,'photo','image/jpeg','jpg',?,1,'upload','2026-07-14','test',1,?,1,?)`);
  for(const name of ["photo","lost","waste","other","bad"]) {
    add.run(name==="other"?2:1,digest(name),name.length,name,name==="waste"?1:null);
    if(name!=="lost") await Bun.write(original+name,name);
  }
  const hashes=["photo","lost","waste","other","bad","absent"].map(digest);
  const check=()=>post("recoverable",{hashes}).then(data);
  expect((await data(await srv.fetch("/api/upload/check",{method:"POST",token:phone.token,json:{hashes}}))).missing)
    .toEqual([digest("other"),digest("absent")]);
  expect(await check()).toEqual({verified:[digest("photo"),digest("bad")],secondary:[]});
  // The byte length and old audit receipt both still match.
  await Bun.write(original+"bad","BAD");
  expect(await check()).toEqual({verified:[digest("photo")],secondary:[]});
  db.query("UPDATE item SET deleted_at=1 WHERE orig_path='photo'").run();
  expect(await check()).toEqual({verified:[],secondary:[]});
  expect((await post("recoverable",{hashes:["xx"]})).status).toBe(400);
  expect((await post("recoverable",{hashes:Array(65).fill(digest("photo"))})).status).toBe(400);
  expect((await post("recoverable",{hashes},(await pairDevice(srv,cookie,"babelfisch")).token)).status).toBe(403);
  expect((await srv.fetch("/api/replicas/recoverable",{method:"POST",cookie,json:{hashes}})).status).toBe(403);
});

test("freeing space needs a recent Mac receipt, even with multiple Android pairings for the same bytes",async()=>{
  const db=srv.db(), sha=digest("original");
  db.query(`INSERT INTO item(owner_id,sha256,kind,mime,ext,bytes,taken_at,taken_src,day,source,uploaded_at,orig_path,thumbs_ok)
    VALUES(1,?,'photo','image/jpeg','jpg',8,1,'upload','2026-07-14','test',1,'sample',1)`).run(sha);
  await Bun.write(srv.dir+"/originals/sample","original");
  const check=()=>post("recoverable",{hashes:[sha,sha]}).then(data);
  const mac=await pairDevice(srv,cookie,"mac"), selection="item:1";
  const macStatus=async (n:number)=>{
    const status=await data(await srv.fetch("/api/status",{cookie}));
    const photo=await data(await srv.fetch("/api/items/1",{cookie}));
    expect(status.verifiedCopy.n).toBe(n);
    expect(!!photo.backup.verifiedAt).toBe(!!n);
    expect(status.verifiedCopy.last).toBe(photo.backup.verifiedAt);
  };
  const previousPhone=await pairDevice(srv,cookie,"android");
  for (const dev of [phone,previousPhone,mac]) {
    await data(await set(dev.deviceId,selection,true));
    const point=await data(await post("prepare",{selection},dev.token));
    await data(await post("verified",{selection,digest:point.digest,ok:true},dev.token));
    expect(await check()).toEqual({verified:[sha],secondary:dev===mac?[sha]:[]});
    await macStatus(dev===mac?1:0);
  }
  db.query("INSERT INTO archive_check(item_id,device_id,sha256,verified_at) VALUES(1,?,?,?)").run(mac.deviceId,sha,Date.now());
  await macStatus(1);
  db.query("DELETE FROM archive_check").run();
  db.query("UPDATE replica_grant SET verified_at=1").run();
  await macStatus(0);
  expect((await check()).secondary).toEqual([]);
  db.query("INSERT INTO archive_check(item_id,device_id,sha256,verified_at) VALUES(1,?,?,?)").run(mac.deviceId,sha,Date.now());
  expect((await check()).secondary).toEqual([sha]);
  db.query("UPDATE auth_device SET revoked_at=1 WHERE id=?").run(mac.deviceId);
  expect((await check()).secondary).toEqual([]);
  await macStatus(0);
});

test("case and normalisation collisions in private folders get distinct portable paths and retain the exact source names",async()=>{
  await data(await set(phone.deviceId,"publish",true));
  const folder=(...path:string[])=>({kind:"folder",path,mtime:1,bytes:0});
  const file=(...path:string[])=>({kind:"file",path,mtime:1,bytes:0,sha256:digest(""),blocks:[]});
  const long="q".repeat(251)+".txt";
  const entries=[folder("Box"),folder("Box","A"),folder("Box","a"),file("Box","A","April"),
    file("Box","a","April"),file("Box","café.txt"),file("Box","cafe\u0301.txt"),file("Box","CAFÉ (2).txt"),
    file("Box",long),file("Box",long.toUpperCase()),
    folder("Box","Plan?"),folder("Box","Plan_"),file("Box","Plan?","Um 10:30*"),
    file("Box","Plan_","Um 10_30_"), file("Box","Fahrt*"),file("Box","Fahrt_"),file("Box","Fahrt_ (2)"),
    file("Box",".. ... "),file("Box","Name. "),file("Box","Früh\nab<>\"|.txt")];
  const selection="private:"+crypto.randomUUID();
  const publish=()=>post("publish",{selection,label:"Box",entries}).then(data);
  const point=await publish();
  entries.reverse();
  expect((await publish()).digest).toBe(point.digest);
  await data(await set(phone.deviceId,selection,true));
  await data(await post("prepare",{selection}));
  const index=await data(await get("index/"+point.digest));
  const files=index.entries as {path:string[];key:string}[];
  expect(files.map(e=>e.key).sort()).toEqual(entries.map(e=>e.path.join("/")).sort());
  expect(new Set(files.map(e=>e.path.join("/").normalize("NFC").toUpperCase())).size).toBe(entries.length);
  for(const entry of files) for (const name of entry.path) {
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
    expect(name).not.toMatch(/[?*:<>|"\x00-\x1f\x7f]|[. ]$/);
    expect(name.length).toBeGreaterThan(0);
  }
  const byKey=new Map(files.map(e=>[e.key,e.path.join("/")]));
  expect(byKey.get("Box/CAFÉ (2).txt")).toBe("Box/CAFÉ (2).txt");
  expect(byKey.get("Box/a/April")).toBe(byKey.get("Box/a")+"/April");
  expect(byKey.get("Box/Plan_/Um 10_30_")).toBe("Box/Plan_/Um 10_30_");
  expect(byKey.get("Box/Plan?/Um 10:30*")).toBe("Box/Plan_ (2)/Um 10_30_");
  expect(byKey.get("Box/Fahrt*")).toBe("Box/Fahrt_ (3)");
  expect(byKey.get("Box/Fahrt_")).toBe("Box/Fahrt_");
  expect(byKey.get("Box/Fahrt_ (2)")).toBe("Box/Fahrt_ (2)");
});
