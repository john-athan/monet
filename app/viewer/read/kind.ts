// Which viewer shows a file: the table of docs/viewer.md "What is shown how", by extension, case-insensitive.
import { extOf } from "../../server/docsniff";
import type { FileRef, Kind } from "../types";

const OF: Record<string, Kind> = {};
const put = (k: Kind, list: string) => { for (const e of list.split(" ")) OF[e] = k; };
put("image", "jpg jpeg png gif webp avif heic heif tif tiff bmp dng cr2 cr3 nef arw raf orf rw2");
put("pdf", "pdf");
put("sheet", "xlsx xlsm");
put("csv", "csv tsv");
put("docx", "docx");
put("mail", "eml emlx msg oft");
put("markdown", "md markdown");
put("html", "html htm");
put("video", "mp4 m4v mov webm mkv 3gp");
put("audio", "mp3 m4a aac wav ogg oga opus flac");
put("text", "txt log json xml yaml yml toml ini conf sh py ts js swift kt go rs c h css sql");

export function kindOf(name: string): Kind {
  const e = extOf(name.replace(/^.*[\\/]/, ""));
  return (e && Object.hasOwn(OF, e) ? OF[e] : "other");
}
/** The same for a file of the row. */
export const kindOfFile = (f: FileRef): Kind => f.k ?? kindOf(f.name);
