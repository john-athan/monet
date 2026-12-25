// Run on a stopped server. The input is the plain directory restored by the Mac or Android.
// Keep original IDs for links between notes. Refuse a merge into an occupied installation.
import { Database } from "bun:sqlite";
import { constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ReplicaIndex } from "../shared/replicas";
import { assert, validHash, validId, regular, under, matches, readRestore } from "./restore-files";

type ObjectToCopy = { source:string; sha:string; size:number; rel:string; offset?:number };

// Only repair a private point already recorded under this owner, selection and
// space. Never publish a head, reassign a source or grant access from an import.
async function privateRepair(db:Database, owner:number, root:string, point:string, index:ReplicaIndex,
    source:string, manifest:string, files:Map<string,ObjectToCopy>) {
  const known = db.query(`SELECT p.pool FROM replica_point p JOIN replica_space s ON s.owner_id=p.owner_id
    WHERE p.digest=? AND p.owner_id=? AND p.selection=? AND s.name=?`)
    .get(point,owner,index.selection,index.space) as {pool:string}|null;
  assert(known && /^source-[1-9]\d*$/.test(known.pool),"Private version does not belong to this owner and server");
  const expected = new Set((db.query("SELECT sha FROM replica_object WHERE digest=?").all(point) as {sha:string}[]).map(r=>r.sha));
  const parts = new Map<string,ObjectToCopy>();
  const target = (pool:string,h:string) => [".replicas",index.space,pool,h.slice(0,2),h].join("/");
  for (const entry of index.entries) {
    const file = under(source,entry.path);
    if (entry.kind === "folder") {
      assert(lstatSync(file).isDirectory(),"Invalid private directory");
      continue;
    }
    assert(entry.kind === "file" && validHash(entry.sha256) && Array.isArray(entry.blocks) &&
      await matches(file,entry.bytes,entry.sha256),"Missing or damaged private file: "+entry.key);
    let offset = 0;
    for (const {sha256:sha,bytes:size} of entry.blocks) {
      assert(validHash(sha) && expected.has(sha) && Number.isSafeInteger(size) && size>0 && size<=8*1024*1024,"Invalid private block");
      if (!parts.has(sha)) parts.set(sha,{source:file,offset,sha,size,rel:target(known.pool,sha)});
      offset+=size;
    }
    assert(offset===entry.bytes,"Wrong private file size");
  }
  assert(parts.size===expected.size,"Private block set does not match server");
  const objects=[...parts.values(),{source:manifest,sha:point,size:lstatSync(manifest).size,rel:target("indices",point)}];
  for (const obj of objects) {
    const to=under(root,obj.rel.split("/"));
    if (!await matches(to,obj.size,obj.sha)) files.set(obj.rel,obj);
  }
}
const columns = {
  folder: "id,name,parent_id",
  item: "id,folder_id,kind,mime,ext,orig_name,width,height,taken_at,tz_min,taken_src,day,lat,lon,camera,exposure,fnumber,iso,focal,duration_ms,uploaded_at,favorite",
  doc: "id,folder_id,kind,format,mime,orig_name,title,modified_at,uploaded_at,recorded,titled,taken_at,taken_src,day,is_text",
  version: "id,doc_id,format,mime,saved_at,kept_at",
};

function empty(db:Database) {
  for (const table of ["item","folder","album","doc","doc_version","replica_grant","replica_point"])
    assert(!db.query(`SELECT 1 FROM ${table} LIMIT 1`).get(), "Target is not empty. Use a fresh installation or --repair.");
}

function insert(db: Database, owner: number, index: ReplicaIndex, names:Map<string,string>) {
  empty(db);
  for (const e of index.entries) {
    assert(e.kind !== "file" && e.meta, "Expected a Monet library");
    const table = e.kind === "version" ? "doc_version" : e.kind;
    const values:Record<string,any> = {};
    for (const name of columns[e.kind].split(",")) values[name] = e.meta[name] ?? null;
    if (e.kind !== "version") values.owner_id = owner;
    if (e.kind === "folder") values.created_at = e.mtime;
    else {
      Object.assign(values,{sha256:e.sha256,bytes:e.bytes,orig_path:names.get(e.key),source:"restore"});
      if (e.kind === "doc") {
        values.state = ["note","other"].includes(values.kind) ? "ok" : "pending";
        if (values.kind === "other" && values.is_text) {
          const path = join(process.env.MONET_ORIGINALS!,values.orig_path);
          const file = Bun.file(path);
          // Keep the search extract bounded even for arbitrary text files.
          if (file.size <= 1024 * 1024) values.text = readFileSync(path,"utf8");
        }
      }
    }
    const keys = Object.keys(values);
    db.query(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(()=>"?").join(",")})`).run(...Object.values(values));
    if (e.kind === "doc") db.query("INSERT INTO doc_fts (rowid,title,text) VALUES (?,?,?)").run(values.id,values.title,values.text ?? "");
  }
  for (const a of index.albums ?? []) {
    assert(validId(a.id) && Array.isArray(a.items) && (a.cover === null || a.items.includes(a.cover)), "Invalid album");
    db.query("INSERT INTO album(id,owner_id,name,cover_item_id,created_at) VALUES (?,?,?,?,?)").run(a.id,owner,a.name,a.cover,a.created);
    for (const [i,id] of a.items.entries()) {
      assert(validId(id), "Invalid album membership");
      db.query("INSERT INTO album_item(album_id,item_id,added_at) VALUES (?,?,?)").run(a.id,id,a.created+i);
    }
  }
  assert(db.query("PRAGMA foreign_key_check").all().length === 0, "Invalid references");
}

async function libraryFiles(db:Database, owner:number, root:string, index:ReplicaIndex, source:string, repair:boolean,
    names:Map<string,string>, files:Map<string,ObjectToCopy>) {
  const verified = new Map<string,ObjectToCopy>();
  const seen = new Set<string>();
  for (const e of index.entries) {
    const m = e.meta;
    assert(m && Object.hasOwn(columns,e.kind) && validId(m.id) && e.key === e.kind+":"+m.id && !seen.has(e.key),
      "Unexpected entry in manifest");
    seen.add(e.key);
    const file = under(source,e.path);
    if (e.kind === "folder") {
      assert(lstatSync(file).isDirectory() && (m.parent_id === null || (validId(m.parent_id) && seen.has("folder:"+m.parent_id) && m.parent_id !== m.id)),
        "Invalid folder: " + e.key);
      continue;
    }
    assert(validHash(e.sha256) && Number.isSafeInteger(e.bytes) && e.bytes >= 0 && await matches(file,e.bytes,e.sha256),
      "Missing or damaged original: " + e.key);
    const ext = e.kind === "item" ? m.ext : m.format;
    assert(typeof ext === "string" && /^[A-Za-z0-9_+-]{0,40}$/.test(ext) && typeof m.mime === "string" && !/[\r\n]/.test(m.mime), "Invalid format");
    const rel = e.sha256.slice(0,2)+"/"+e.sha256+(ext ? "."+ext : "");
    const obj = {source:file,sha:e.sha256,size:e.bytes,rel};
    names.set(e.key,rel);
    verified.set(obj.sha,obj);
    if (!repair) files.set(rel,obj);
  }
  if (repair) {
    // Match the database's own hash and size, never the ID or filename from a backup.
    const rows = db.query(`SELECT orig_path,sha256,bytes FROM item WHERE owner_id=?
      UNION SELECT orig_path,sha256,bytes FROM doc WHERE owner_id=?
      UNION SELECT v.orig_path,v.sha256,v.bytes FROM doc_version v JOIN doc d ON d.id=v.doc_id WHERE d.owner_id=?`)
      .all(owner,owner,owner) as {orig_path:string;sha256:string;bytes:number}[];
    const space = (db.query("SELECT name FROM replica_space WHERE owner_id=?").get(owner) as {name:string}|null)?.name;
    for (const row of rows) {
      const o = verified.get(row.sha256);
      if (!o || o.size !== row.bytes) continue;
      const paths = [row.orig_path];
      const pinned = space && [".replicas",space,"library",o.sha.slice(0,2),o.sha].join("/");
      if (pinned && existsSync(under(root,pinned.split("/")))) paths.push(pinned);
      for (const rel of paths) {
        const to = under(root,rel.split("/"));
        if (!await matches(to,o.size,o.sha)) files.set(rel,{...o,rel});
      }
    }
  }
}

async function recover() {
  const {values:v} = parseArgs({options:{from:{type:"string"},point:{type:"string"},owner:{type:"string"},apply:{type:"boolean"},repair:{type:"boolean"}}});
  const owner = Number(v.owner), path = process.env.MONET_DB, originals = process.env.MONET_ORIGINALS;
  assert(path && regular(path) && originals && v.from && validHash(v.point) && validId(owner),
    "Set MONET_DB and MONET_ORIGINALS. Pass --from DIR --point SHA256 --owner ID [--repair] [--apply].");
  const { source, index, manifest } = readRestore(v.from, v.point);
  const privatePoint = v.repair && index.selection.startsWith("private:");
  assert(privatePoint || index.selection === "library" ||
    (v.repair && /^(doc|album|folder|item):[1-9]\d*$/.test(index.selection)), "Requires a complete Monet library");
  const db = new Database(path,{readonly:!v.apply, create:false, strict:true});
  db.exec("PRAGMA foreign_keys=ON");
  assert(db.query("SELECT 1 FROM owner WHERE id = ?").get(owner), "No such owner");
  if (!v.repair) empty(db);
  const names = new Map<string,string>();
  const root = resolve(originals);
  const files = new Map<string,ObjectToCopy>();
  if (privatePoint) await privateRepair(db,owner,root,v.point,index,source,manifest,files);
  else await libraryFiles(db,owner,root,index,source,!!v.repair,names,files);
  const bytes = Array.from(files.values()).reduce((n,f)=>n+f.size,0);
  console.log(`Verified ${index.entries.length} entries. ${v.repair?"Repair":"Import"} ${files.size} originals (${bytes} bytes).`);
  if (!v.apply) { db.close(); console.log("Dry run. Nothing changed."); return; }
  assert(!lstatSync(root,{throwIfNoEntry:false})?.isSymbolicLink(),"Invalid originals directory");
  mkdirSync(root,{recursive:true,mode:0o700});
  const fs = statfsSync(root);
  assert(fs.bavail * fs.bsize - bytes >= Number(process.env.MONET_DISK_RESERVE ?? 10 * 1024 ** 3),"Insufficient free space");
  const stage = mkdtempSync(join(root,"restore-"));
  let keep = false;
  try {
    for (const o of files.values()) {
      const p = join(stage,o.rel);
      mkdirSync(dirname(p),{recursive:true,mode:0o700});
      if (o.offset == null) copyFileSync(o.source,p,constants.COPYFILE_EXCL);
      else {
        const part = await Bun.file(o.source).slice(o.offset,o.offset+o.size).arrayBuffer();
        writeFileSync(p,new Uint8Array(part),{flag:"wx",mode:0o600});
      }
      assert(await matches(p,o.size,o.sha), "Failed to verify staged file: "+o.rel);
    }
    if (!v.repair) {
      for (const [key,rel] of names) names.set(key,stage.slice(root.length+1)+"/"+rel);
      db.transaction(()=>insert(db,owner,index,names)).immediate();
      keep = true;
    } else for (const o of files.values()) {
      const to = under(root,o.rel.split("/"));
      mkdirSync(dirname(to),{recursive:true,mode:0o700});
      if (existsSync(to)) {
        assert(regular(to),"Unexpected target: "+to);
        linkSync(to,to+"."+crypto.randomUUID()+".damaged");
      }
      renameSync(join(stage,o.rel),to);
      assert(await matches(to,o.size,o.sha),"Repair failed: "+o.rel);
      db.query("DELETE FROM original_check WHERE owner_id=? AND path=?").run(owner,o.rel);
    }
  } finally {
    if (!keep) rmSync(stage,{recursive:true,force:true});
    db.close();
  }
  console.log("Verified. Start Monet to rebuild previews, note links and search indexes.");
}

try { await recover(); } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
