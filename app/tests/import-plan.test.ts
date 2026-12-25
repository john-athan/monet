// A local plan must work without credentials or network access. No personal cloud folders.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "./helpers";
import { sendFile, sha256File } from "../tools/upload-lib";

let dir:string, root:string, report:string;
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"monet-plan-"));
  root=join(dir,"input");
  report=join(dir,"review.json");
  mkdirSync(root);
});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));

function put(name:string,text:string) {
  const path=join(root,name);
  mkdirSync(join(path,".."),{recursive:true});
  writeFileSync(path,text);
}
function run(tool:string,...args:string[]) {
  // A stale local credential must never turn a plan into an upload.
  return Bun.spawnSync([process.execPath,join(ROOT,"tools/import-"+tool+".ts"),root,...args],{
    env:{...process.env,MONET_ORIGIN:"http://127.0.0.1:1",MONET_SESSION:"ignored-session",MONET_TOKEN:"ignored-token"},
  });
}
function plan(tool:string) {
  const p=run(tool,"--plan",report);
  expect(p.exitCode,p.stderr.toString()).toBe(0);
  expect(statSync(report).mode&0o077).toBe(0);
  const text=readFileSync(report,"utf8");
  expect(text).not.toContain("ignored-");
  expect(text).not.toContain(root);
  return JSON.parse(text);
}

test("Drive plan accounts for every logical path and marks files needing export or private backup",()=>{
  put("A/list.csv","a,b\n");
  put("B/copy.csv","a,b\n");
  put("B/plan.gsheet","sensitive pointer");
  put("B/empty.txt","");
  put("B/unknown.unlisted","personal data");
  put(".hidden.txt","private");
  put("Pictures/Ferien/see.jpg","example");
  put("Pictures/Ferien/list.csv","not media");
  put("B/large.txt","");
  truncateSync(join(root,"B/large.txt"),8*1024**3+1);
  symlinkSync(join(root,"A"),join(root,"Link"));
  mkdirSync(join(root,"Empty"));
  const result=plan("drive");
  expect(result).toMatchObject({source:"drive",uniqueFiles:2,uniqueBytes:11});
  expect(result.files).toContainEqual(expect.objectContaining({path:"B/copy.csv",duplicateOf:"A/list.csv",folder:"B"}));
  expect(result.files).toContainEqual(expect.objectContaining({path:"Pictures/Ferien/see.jpg",album:"Ferien"}));
  for (const [path,reason] of [["Link","link"],["B/plan.gsheet","export"],["B/empty.txt","empty"],
    ["B/large.txt","too-large"],["B/unknown.unlisted","unsupported"],[".hidden.txt","hidden"],
    ["Pictures/Ferien/list.csv","not-media"],["Empty","empty-folder"]]) {
    expect(result.skipped).toContainEqual({path,reason});
  }
  expect(readFileSync(report,"utf8")).not.toContain("sensitive pointer");
  expect(run("drive","--plan",report).exitCode).not.toBe(0);
});

test("Photos rehearsal counts unique originals, edited media, album placements and usable sidecars",()=>{
  put("Google Fotos/Fotos von 2023/A.jpg","original");
  put("Google Fotos/Venedig/A.jpg","original");
  put("Google Fotos/Venedig/A-bearbeitet.jpg","edited");
  put("Google Fotos/Venedig/A-metadata.json",JSON.stringify({
    title:"A.jpg",photoTakenTime:{timestamp:"1680000000"},geoData:{latitude:45.44,longitude:12.33},
  }));
  put("Google Fotos/Papierkorb/weg.jpg","gone");
  const result=plan("takeout");
  expect(result).toMatchObject({source:"takeout",uniqueFiles:2,uniqueBytes:14});
  expect(result.files).toHaveLength(3);
  expect(result.files).toContainEqual(expect.objectContaining({path:"Google Fotos/Venedig/A-bearbeitet.jpg",
    album:"Venedig",hasDate:true,hasLocation:true}));
  expect(result.files).toContainEqual(expect.objectContaining({path:"Google Fotos/Fotos von 2023/A.jpg",album:null}));
  expect(result.skipped).toContainEqual({path:"Google Fotos/Papierkorb/weg.jpg",reason:"trash"});
  expect(readFileSync(report,"utf8")).not.toContain("45.44");
});

test("a missing output argument or a report inside the source fails before reading a remote service",()=>{
  for (const tool of ["drive","takeout"]) {
    expect(run(tool,"--plan").exitCode).toBe(2);
    expect(run(tool,"--plan",join(root,"plan.json")).exitCode).not.toBe(0);
    expect(run(tool,"--dryrun").exitCode).toBe(2);
    expect(run(tool,"--parallel","no").exitCode).toBe(2);
  }
});

test("importers require a plain HTTPS origin except for loopback fixtures",()=>{
  for (const origin of ["http://example.invalid","ftp://127.0.0.1","https://me:pw@example.invalid",
    "https://example.invalid/a","https://example.invalid?path=", "https://example.invalid#here", "bad"]) {
    // Nothing to upload, so even an accidentally accepted origin gets no requests.
    const r=run("drive","--origin",origin,"--dry-run");
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).not.toContain("me:pw");
  }
  for (const origin of ["https://example.invalid:8443/", "http://localhost:9000","http://[::1]:8000"]) {
    expect(run("drive","--origin",origin,"--dry-run").exitCode).toBe(0);
  }
});

test("a reviewed import refuses changed candidates and sidecars before contacting the server",()=>{
  put("A.jpg","abc");
  put("A.json",JSON.stringify({title:"A.jpg",photoTakenTime:{timestamp:"1680000000"}}));
  plan("takeout");
  const check=(tool:string)=>{
    const r=run(tool,"--reviewed",report,"--dry-run");
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.toString()).toContain("changed since review");
  };
  put("A.json",JSON.stringify({title:"A.jpg",photoTakenTime:{timestamp:"1680003600"}}));
  check("takeout");
  check("drive");
  rmSync(report);
  plan("drive");
  put("privat.txt","not approved");
  check("drive");
  rmSync(join(root,"privat.txt"));
  put("A.jpg","def");
  check("drive");
  expect(run("drive","--reviewed",report,"--plan",join(dir,"again.json")).exitCode).toBe(2);
});

test("Photos excludes symlinked sidecars and reports only valid date and location hints",()=>{
  put("good.jpg","abc"); put("bad.jpg","xyz");
  put("good.json",JSON.stringify({title:"good.jpg",photoTakenTime:{timestamp:"-999"},geoData:{latitude:0,longitude:0},
    geoDataExif:{latitude:48.2,longitude:11.2}}));
  const outside=join(dir,"external.json");
  writeFileSync(outside,JSON.stringify({title:"bad.jpg",photoTakenTime:{timestamp:"1680000000"},geoData:{latitude:2,longitude:1}}));
  symlinkSync(outside,join(root,"bad.json"));
  const result=plan("takeout");
  expect(result.files).toContainEqual(expect.objectContaining({path:"good.jpg",hasDate:false,hasLocation:true}));
  expect(result.files).toContainEqual(expect.objectContaining({path:"bad.jpg",hasDate:false,hasLocation:false}));
  expect(result.skipped).toContainEqual({path:"bad.json",reason:"link"});
});

test("import resumes at a valid offset and rejects an invalid or permanently stalled server",async()=>{
  put("sample.txt","resume");
  const file=join(root,"sample.txt"),sha=await sha256File(file);
  let mode="resume",requests=0;
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const body=await req.text();
    requests++;
    if(requests===1 || mode==="stall" && requests<10)
      return Response.json({received:mode==="resume"?2:mode==="invalid"?-2:0},{status:409});
    return Response.json({doc:{body},duplicate:false});
  }});
  try {
    const send=()=>sendFile({origin:server.url.origin,session:"test"},file,sha);
    expect(await send()).toMatchObject({doc:{body:"sume"}});
    requests=0; mode="invalid";
    await expect(send()).rejects.toThrow("offset");
    expect(requests).toBe(1);
    requests=0; mode="stall";
    await expect(send()).rejects.toThrow("stalled");
    expect(requests).toBeLessThan(10);
  } finally {server.stop(true)}
});
