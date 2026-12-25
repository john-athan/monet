// An assistant can search one owner's library, read bounded excerpts and ask for
// a rendered preview. Every lookup, including a ref from an earlier turn,
// rechecks ownership and deletion. No client-supplied path reaches the filesystem.
import { db } from "./db";
import * as docs from "./docs";
import { pageLines } from "./doctext";
import { thumbPath } from "./ingest";
import { SHOWN } from "./library";
import { HttpError } from "./util";
import { GERMAN_NAMES } from "./names";

// Place names in the index follow Monet's display language. Match either
// spelling without expanding the text or filename search for other fields.
const placeAliases = new Map<string,string>();
for (const [en,de] of Object.entries(GERMAN_NAMES)) {
  placeAliases.set(en.toLowerCase(),de);
  placeAliases.set(de.toLowerCase(),en);
}

type Input = Record<string, unknown>;
interface Hit {
  ref: string; title: string; href: string; detail: string; at: number; image?: string; page?: number;
}
const tidy = (s: unknown, n = 160) => typeof s === "string" ? s.replace(/\s+/g," ").trim().slice(0,n) : "";
const missing = () => new HttpError(404, "Das gibt es nicht (mehr).");
const invalid = () => new HttpError(400, "Ungültige Suchanfrage.");
const pageNumber = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0 && Number(n) <= 100000 ? Number(n) : 0;
const day = (s:unknown) => {
  if (s == null || s === "") return null;
  if (typeof s !== "string" || !/^\d{4}-\d\d-\d\d$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0,10) !== s) throw invalid();
  return s;
};

function matches(owner:number, b:Input, photos:boolean) {
  const format=tidy(b.format).toLowerCase().replace(/^\./,"");
  if (format && !/^[a-z0-9][a-z0-9+_-]{0,20}$/.test(format)) throw invalid();
  const person=tidy(b.person), folder=tidy(b.folder), words=tidy(b.query), kind=tidy(b.kind);
  const from=day(b.from), through=day(b.through);
  if (from && through && through < from) throw invalid();
  const where=["i.owner_id = ?", "i.deleted_at IS NULL"];
  const args:(number|string)[]=[owner];
  const add=(sql:string,...params:(number|string)[])=>{where.push(sql);args.push(...params);};
  if (photos && b.action==="photos") {
    // Match the gallery, including its burst grouping. Leave exact file searches alone.
    add(SHOWN);
    add("i.kind = ?",kind==="video" ? "video" : "photo");
  } else if (kind) add("i.kind = ?",kind);
  if (format) add(`(lower(i.${photos ? "ext" : "format"}) = ? OR substr(lower(i.orig_name), -length(?)) = ?)`,format,"."+format,"."+format);
  if (folder) add("EXISTS (SELECT 1 FROM folder f WHERE f.id=i.folder_id AND f.owner_id=i.owner_id AND lower(f.name)=lower(?))",folder);
  const when=photos?"i.day":"coalesce(i.day,date(i.modified_at/1000,'unixepoch'))";
  if (from) add(when+" >= ?",from);
  if (through) add(when+" <= ?",through);
  if (person) {
    if (!photos) return {hits:[] as Hit[]};
    const people = db.query("SELECT id,name FROM person WHERE owner_id=? AND hidden=0 AND name IS NOT NULL").all(owner) as {id:number;name:string}[];
    const same = (v:string) => v.trim().toLocaleLowerCase()===person.toLocaleLowerCase();
    const found=people.filter(p=>same(p.name) || same(p.name.split(" ")[0]));
    if (found.length>1) return {ambiguous:true,hits:[] as Hit[]};
    if (!found.length) return {hits:[] as Hit[]};
    add("EXISTS (SELECT 1 FROM face f WHERE f.item_id=i.id AND f.person_id=?)",found[0].id);
  }
  if (words) {
    const raw=docs.ftsMatch(words);
    const alias=photos ? docs.ftsMatch(placeAliases.get(words.toLowerCase()) ?? "") : null;
    const m=raw && alias ? `(${raw}) OR place : (${alias})` : raw;
    const fts=photos?"item_fts":"doc_fts";
    const text=photos?"i.orig_name":"i.title || ' ' || coalesce(i.orig_name,'')";
    add(`(instr(lower(${text}),lower(?))>0${m? " OR i.id IN (SELECT rowid FROM "+fts+" WHERE "+fts+" MATCH ?)":""})`,words,...(m?[m]:[]));
  }
  const cols=photos ? "i.orig_name AS title,i.taken_at AS at,i.thumbs_ok AS preview,i.day AS date" :
    "i.title,i.modified_at AS at,(i.pages>0 AND i.state='ok') AS preview,i.format AS date";
  const counted = b.countOnly===true && b.action==="photos";
  const rows=db.query(`SELECT i.id, i.kind, ${cols},${counted?"count(*) OVER ()":"NULL"} AS total FROM ${photos?"item":"doc"} i WHERE ${where.join(" AND ")} ORDER BY at DESC,i.id DESC LIMIT 9`)
    .all(...args) as {id:number;title:string|null;at:number;kind:string;preview:number;date:string;total:number|null}[];
  const hits:Hit[]=rows.map(r=>{
    const ref=(photos?"item/":"doc/")+r.id;
    const title=tidy(r.title,96) || r.kind+" "+r.id;
    const href=(photos?"/foto/":r.kind==="note"?"/notiz/":"/datei/")+r.id;
    return {ref,title,href,at:r.at,detail:title+(r.date?" · "+r.date:""),...(r.preview?{image:"/api/babelfisch/preview/"+ref+"/1"}:{})};
  });
  return {hits,total:rows[0]?.total ?? 0};
}

function ownedDoc(owner:number,id:number) {
  const d=docs.rowById(id);
  if (!d || d.owner_id!==owner || d.deleted_at!=null) throw missing();
  return d as typeof d & {text:string|null};
}
function ownedItem(owner:number,id:number) {
  const row=db.query("SELECT sha256, orig_name, ocr_text, thumbs_ok, taken_at FROM item WHERE owner_id=? AND id=? AND deleted_at IS NULL")
    .get(owner,id) as {sha256:string;orig_name:string;ocr_text:string|null;thumbs_ok:number;taken_at:number}|null;
  if (!row) throw missing();
  return row;
}
function transcript(type:"item"|"doc",id:number) {
  return docs.transcriptRow(type,id)?.segments.map(s=>s.t).join(" ") || "";
}
function excerpt(value:string, about:string) {
  const text=value.replace(/\s+/g," ").trim();
  const start=about ? Math.max(0,text.toLowerCase().indexOf(about.toLowerCase())-100) : 0;
  return text.slice(start,start+1800);
}
async function read(owner:number,b:Input):Promise<Hit> {
  const match=/^(doc|item)\/([1-9]\d*)$/.exec(tidy(b.ref));
  if (!match || !Number.isSafeInteger(Number(match[2]))) throw missing();
  const id=Number(match[2]),ref=match[0],n=pageNumber(b.page??1);
  if (!n) throw invalid();
  const about=tidy(b.query);
  if (match[1]==="item") {
    const i=ownedItem(owner,id);
    if(n!==1) throw missing();
    const detail=excerpt(transcript("item",id) || i.ocr_text || "",about);
    return {ref,title:tidy(i.orig_name)||(b.language==="de"?"Foto":"Photo"),at:i.taken_at,href:"/foto/"+id,detail,
      ...(i.thumbs_ok?{image:"/api/babelfisch/preview/"+ref+"/1"}:{})};
  }
  const d=ownedDoc(owner,id);
  let value="";
  if (d.kind==="sheet" && d.sheets) {
    const from=pageNumber(b.row??1);
    if (!from) throw invalid();
    const out=await docs.sheetRows(d,n-1,from-1,12);
    value=out.rows.map(r=>r.slice(0,12).join(", ")).join(". ");
  } else {
    if (n>(d.pages||1)) throw missing();
    value=pageLines(id,n)?.map(line=>line[4]).join(" ") || "";
    if (!value && n===1 && (b.page==null || (d.pages||1)===1)) value=transcript("doc",id)||d.text||"";
  }
  const detail=excerpt(value,about);
  return {ref,title:tidy(d.title),page:n,at:d.modified_at,href:(d.kind==="note"?"/notiz/":"/datei/")+id,detail,
    ...(d.pages && d.state==="ok" ? {image:"/api/babelfisch/preview/"+ref+"/"+n}:{})};
}

export async function lookup(owner:number,b:Input) {
  const de=b.language==="de";
  function found(total:number,type:"match"|"photo"|"video",more=false) {
    if (de) {
      const noun=type==="match"?"Treffer":type==="photo"?"Foto":"Video";
      const n=more?"mehr als acht":total===1?(type==="match"?"einen":"ein"):String(total);
      return "Ich habe "+n+" "+noun+(type==="match" || total===1?"":"s")+" gefunden.";
    }
    const count=more?"more than eight":String(total);
    return "I found "+count+" "+type+(total===1?".":type==="match"?"es.":"s.");
  }
  if (b.action==="read") {
    const item=await read(owner,b);
    const label=item.ref.startsWith("item/") ? "" : item.title+". ";
    return {speech:item.detail ? label+item.detail.slice(0,600) : de ? "Für diese Auswahl gibt es keinen lesbaren Text." : "There is no readable text for that selection.",items:[item]};
  }
  if (!["photos","docs","search"].includes(String(b.action))) throw invalid();
  const photos=b.action==="docs"?null:matches(owner,b,true);
  if (photos?.ambiguous) return {speech:de?"Mehrere Personen haben diesen Namen. Bitte nenne den vollständigen Namen.":"I found more than one person with that name. Please use their full name.",items:[]};
  const files=b.action==="photos"?null:matches(owner,b,false);
  const all=[...photos?.hits??[],...files?.hits??[]].sort((a,b)=>b.at-a.at);
  const items=all.slice(0,8), n=items.length;
  if (!n) return {speech:de?"Ich habe in deiner Mediathek keine Treffer gefunden.":"I found no matches in your library.",items};
  if (b.action==="photos" && b.countOnly===true) {
    const total=photos && "total" in photos ? photos.total : 0;
    const type=b.kind==="video"?"video":"photo";
    return {speech:found(total,type),items};
  }
  const more=all.length>8;
  if (items.every(i=>i.ref.startsWith("item/"))) {
    const type=b.kind==="video"?"video":b.action==="photos"?"photo":"match";
    return {speech:found(n,type,more),items};
  }
  // Camera filenames are identifiers for the client. Never turn them into a spoken list.
  const imageLabel=de?"Ein Bild oder Video":"An image or video";
  const readable=items.slice(0,3).map((i,k)=>(de?"Nummer "+(k+1)+", ":(k+1)+". ")+(i.ref.startsWith("item/")?imageLabel:i.title));
  const speech=found(n,"match",more)+" "+readable.join(". ")+".";
  return {speech,items};
}

export async function preview(owner:number,kind:string,id:number,n:number) {
  if (!Number.isSafeInteger(id) || !pageNumber(n)) throw missing();
  let path:string|null=null;
  if (kind==="item") {
    const item=ownedItem(owner,id);
    if (item.thumbs_ok && n===1) path=thumbPath(item.sha256,"m");
  } else if (kind==="doc") {
    const d=ownedDoc(owner,id);
    if (d.state==="ok" && d.pages && n<=d.pages) path=await docs.pageFile(d,"p",n);
  }
  if (!path) throw missing();
  const file=Bun.file(path);
  if (!await file.exists() || file.size>8*1024*1024) throw missing();
  return new Response(file,{headers:{"content-type":"image/webp","cache-control":"private, no-store"}});
}
