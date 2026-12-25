import {test, expect} from "bun:test";
import {pairDevice,seedSession,startServer} from "./helpers";

test("Babelfisch is bearer-only and confined to the paired library, including subsequent lookups", async()=>{
  const srv=await startServer();
  try {
    const cookie=await seedSession(srv);
    const {token,deviceId}=await pairDevice(srv,cookie,"babelfisch");
    expect(token).toBeString();
    const db=srv.db();
    const current=(db.query("SELECT id FROM owner LIMIT 1").get() as any).id;
    const second=(db.query("INSERT INTO owner (name,created_at) VALUES ('Neighbour',0) RETURNING id").get() as any).id;
    const read=(json:unknown,headers:Record<string,string>={})=>srv.fetch("/api/babelfisch/read",{method:"POST",token,json,headers});
    const result=async(b:unknown)=>{const r=await read(b);expect(r.status).toBe(200);return await r.json() as any;};
    const doc=(id:number, owner:number,fmt:string,title:string,text:string,del:number|null=null)=>{
      db.query("INSERT INTO doc(id,owner_id,sha256,kind,format,mime,bytes,title,modified_at,uploaded_at,source,orig_path,state,text,deleted_at) VALUES(?,?,?,'other',?,'text/plain',1,?, ?,1,'test','path','ok',?,?)")
        .run(id,owner,String(id).padStart(64,"a"),fmt,title,id,text,del);
      db.query("INSERT INTO doc_fts(rowid,title,text) VALUES(?,?,?)").run(id,title,text);
    };
    doc(1,current,"pdf","Travel pass","Meeting on the waterfront");
    doc(2,second,"pdf","Private pass","Secret");
    doc(3,current,"pdf","Deleted pass","Removed",Date.now());
    for (let i=4;i<23;i++) doc(i,current,"bin","Test "+i,"");
    const docs=await (await read({action:"docs",format:".PDF"},{"x-monet-of":String(second)})).json() as any;
    expect(docs.items.map((i:any)=>i.title)).toEqual(["Travel pass"]);
    expect((await result({action:"search",query:"waterfront"})).items[0].ref).toBe("doc/1");
    expect((await result({action:"read",ref:"doc/1"})).items[0].detail).toContain("waterfront");
    for (const id of [2,3]) {
      expect((await read({action:"read",ref:"doc/"+id})).status).toBe(404);
      expect((await srv.fetch("/api/babelfisch/preview/doc/"+id+"/1",{token})).status).toBe(404);
    }
    const sha="a".repeat(64);
    for(const [id,owner] of [[1,current],[2,second]]) {
      db.query("INSERT INTO item(id,owner_id,sha256,kind,mime,ext,bytes,taken_at,taken_src,day,orig_name,source,uploaded_at,orig_path,thumbs_ok) VALUES(?,?,?,'photo','image/jpeg','jpg',1,1,'upload','2026-07-14','Lake.jpg','test',1,'path',1)").run(id,owner,sha);
      db.query("INSERT INTO person(id,owner_id,name,created_at) VALUES(?,?,'Nora',1)").run(id,owner);
      db.query("INSERT INTO face(item_id,x,y,w,h,vec,person_id) VALUES(?,1,1,1,1,?,?)").run(id,new Uint8Array([0]),id);
    }
    await Bun.write(srv.dir+"/data/t/aa/"+sha+"-m.webp","preview");
    const images=await result({action:"photos",person:"nora",format:"jpg",from:"2026-06-01",through:"2026-08-31"});
    expect(images.items.length).toBe(1);
    for (const id of [1,2]) db.query("INSERT INTO item_fts(rowid,place) VALUES(?,'Venedig')").run(id);
    for (const query of ["venice","Venedig"]) {
      const byCity=await result({action:"photos",query});
      expect(byCity.items.map((row:any)=>row.href)).toEqual(["/foto/1"]);
      expect(byCity.items[0]).not.toHaveProperty("lat");
      expect(byCity.items[0]).not.toHaveProperty("lon");
    }
    expect(images.speech).toBe("I found 1 photo.");
    const german=await result({action:"photos",language:"de"});
    expect(german.speech).toBe("Ich habe ein Foto gefunden.");
    expect(german.speech).not.toContain("Lake.jpg");
    expect((await result({action:"photos",language:"de",countOnly:true})).speech).toBe(german.speech);
    expect((await result({action:"docs",format:"pdf",language:"de"})).speech).toContain("einen Treffer");
    expect((await result({action:"search",language:"de",query:"no-such-item"})).speech).toContain("keine Treffer");
    expect((await result({action:"photos",language:"unknown"})).speech).toBe(images.speech);
    expect(images.speech).not.toContain("Lake.jpg");
    expect((await result({action:"search",format:"jpg"})).speech).not.toContain("Lake.jpg");
    db.query("UPDATE item SET burst_rank=2 WHERE id=1").run();
    expect((await result({action:"photos",person:"Nora"})).items).toHaveLength(0);
    db.query("UPDATE item SET burst_rank=NULL WHERE id=1").run();
    expect((await result({action:"photos",kind:"video"})).items).toHaveLength(0);
    expect((await result({action:"photos",countOnly:true})).speech).toBe("I found 1 photo.");
    expect(await (await srv.fetch(images.items[0].image,{token})).text()).toBe("preview");
    expect((await srv.fetch("/api/babelfisch/preview/item/2/1",{token})).status).toBe(404);
    expect((await result({action:"photos",person:"Nora",query:"forest"})).items.length).toBe(0);
    expect((await result({action:"photos",person:"Nora",through:"2026-02-01"})).items.length).toBe(0);
    db.query("INSERT INTO person(owner_id,name,created_at) VALUES(?,'Nora B',1)").run(current);
    expect((await result({action:"photos",person:"Nora"})).speech).toContain("full name");
    expect((await result({action:"photos",person:"Nora",language:"de"})).speech).toContain("vollständigen Namen");
    db.query("UPDATE item SET deleted_at=1 WHERE id=1").run();
    expect((await srv.fetch(images.items[0].image,{token})).status).toBe(404);
    expect((await read({action:"delete",ref:"doc/1"})).status).toBe(400);
    expect((await srv.fetch("/api/export/ack",{token,method:"POST",json:{ids:[1]}})).status).toBe(403);
    expect((await srv.fetch("/api/babelfisch/read",{method:"POST",cookie,json:{action:"search"}})).status).toBe(403);
    expect((await srv.fetch("/api/babelfisch/read",{method:"POST",token:(await pairDevice(srv,cookie)).token,json:{action:"search"}})).status).toBe(403);
    await srv.fetch("/api/devices/"+deviceId,{method:"DELETE",cookie});
    expect((await read({action:"search"})).status).toBe(401);
  } finally {await srv.stop();}
},30000);
