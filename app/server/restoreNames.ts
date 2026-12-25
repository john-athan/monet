import type { ReplicaEntry } from "../shared/replicas";

// Android's document provider can silently substitute these characters. Give
// both clients the same path before writing the immutable restore index.
export function portableName(name: string) {
  return name.replace(/[\/\\:*?"<>|\0-\x1f\x7f]/g,"_").replace(/[. ]+$/,"") || "Datei";
}

// A phone or a case-sensitive disk can hold names that a Mac treats as the
// same path. Reserve each original spelling before allocating numbered names.
function identity(parent:string, name:string) {
  return parent + "\0" + name.normalize("NFC").toUpperCase().normalize("NFC");
}

function numbered(name:string, n:number) {
  const suffix = " (" + n + ")";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && Buffer.byteLength(name.slice(dot)) <= 40 ? name.slice(dot) : "";
  const stem = name.slice(0,name.length - ext.length);
  let bytes = Buffer.byteLength(suffix + ext), prefix = "";
  for (const c of stem) {
    bytes += Buffer.byteLength(c);
    if (bytes > 255) break;
    prefix += c;
  }
  return prefix + suffix + ext;
}

export class RestoreNames {
  private used = new Map<string,number>();
  private reserved = new Set<string>();

  reserve(parent:string, name:string) { this.reserved.add(identity(parent,name)); }

  choose(parent:string, name:string) {
    const key = identity(parent,name);
    let n = this.used.get(key);
    if (n == null) {
      this.used.set(key,1);
      return name;
    }
    for (;;) {
      const next = numbered(name,++n), value = identity(parent,next);
      if (this.used.has(value) || this.reserved.has(value)) continue;
      this.used.set(key,n);
      this.used.set(value,1);
      return next;
    }
  }
}

// Input is sorted by the exact source key, with every directory before its
// children. Keep key unchanged. Only the exported path may need a suffix.
export function privatePaths(entries:ReplicaEntry[]) {
  const names = new RestoreNames(), directories = new Map<string,string[]>();
  directories.set("",[]);
  const parentOf = (e:ReplicaEntry) => e.key.slice(0,Math.max(0,e.key.lastIndexOf("/")));
  const kept = new Map<string,string>();
  for (const e of entries) names.reserve(parentOf(e),portableName(e.path.at(-1)!));
  // Give an already portable name priority over a substitution. For example,
  // "Fahrt*" and "Fahrt_" must not cause the latter to change its name.
  for (const e of entries) {
    const original = e.path.at(-1)!;
    if (portableName(original) === original) kept.set(e.key,names.choose(parentOf(e),original));
  }
  for (const e of entries) {
    const parent = parentOf(e);
    const name = kept.get(e.key) ?? names.choose(parent,portableName(e.path.at(-1)!));
    e.path = [...directories.get(parent)!,name];
    if (e.kind === "folder") directories.set(e.key,e.path);
  }
}
