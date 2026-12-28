import { expect, test } from "bun:test";
import { fileOf, PHONE, phoneTabOf, sectionOf, stackQuery } from "../client/lib/nav";

test("opening, switching and folding stacks keeps the search and other filters", () => {
  const filter = new URLSearchParams({ q: "Mia & Isa + Köln", jahr: "2016" });
  const a = stackQuery("?" + filter, 28);
  expect(new URLSearchParams(a).get("q")).toBe("Mia & Isa + Köln");
  const b = stackQuery(a, 29);
  expect(new URLSearchParams(b).getAll("stapel")).toEqual(["29"]);
  expect(stackQuery(b, null)).toBe(filter.toString());
  expect(stackQuery("", 28)).toBe("stapel=28");
  expect(stackQuery("?stapel=28", null)).toBe("");
});

test("the recordings are a tab of Audio", () => {
  expect(fileOf("/audio/aufnahmen")).toBe("audio");
  expect(fileOf("/audiobuch")).toBeNull();
  expect(sectionOf("/audio/aufnahmen")).toBe("ablage");
});

test("the phone's bar has the notes; Dinge belongs to Personen there", () => {
  expect(PHONE.map(t => t.key)).toEqual(["fotos", "personen", "notizen", "orte", "alben", "ablage"]);
  expect(["/", "/dinge", "/personen/3", "/notizen", "/notiz/4", "/ablage/2", "/dokumente", "/datei/5"].map(phoneTabOf))
    .toEqual(["fotos", "personen", "personen", "notizen", "notizen", "ablage", "ablage", "ablage"]);
});
