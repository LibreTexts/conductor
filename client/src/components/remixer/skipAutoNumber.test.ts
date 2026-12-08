import { describe, expect, it } from "vitest";
import {
  buildBookPaths,
  computeRemixerOrdinalPathsMap,
  getRemixerDisplayTitle,
} from "./services";
import type { PathLevelFormat, RemixerSubPage } from "./model";

// "Skip Auto Number": the page drops out of the visible sequence (siblings close
// the gap), shows only its user-typed index (blank = no number), and everything
// under it is unnumbered. The publish job mirrors this in remixer-service.ts
// getDisplayTitle, reading the formattedPath built here.

const node = (
  id: string,
  parentID: string,
  extra: Partial<RemixerSubPage> = {},
): RemixerSubPage =>
  ({
    "@id": id,
    "@title": `Page ${id}`,
    title: `Page ${id}`,
    "@href": "",
    "@subpages": false,
    article: "topic",
    parentID,
    namespace: "dev",
    "uri.ui": "",
    ...extra,
  }) as RemixerSubPage;

const formats: PathLevelFormat[] = [
  { level: 1, prefix: "Chapter", start: 1, type: "numeric" },
];

const book = (skipExtra: Partial<RemixerSubPage> = {}): RemixerSubPage[] => [
  node("root", "-1"),
  node("c1", "root"),
  node("c2", "root", { skipAutoNumber: true, ...skipExtra }),
  node("c2-1", "c2"),
  node("c2-1-1", "c2-1"),
  node("c3", "root"),
];

const titles = (pages: RemixerSubPage[]): Record<string, string> => {
  const nodesById = new Map(pages.map((p) => [p["@id"], p]));
  const ordinalPathById = computeRemixerOrdinalPathsMap(pages, formats);
  return Object.fromEntries(
    pages.map((p) => [
      p["@id"],
      getRemixerDisplayTitle(
        p,
        ordinalPathById.get(p["@id"]) ?? [],
        false,
        false,
        {
          isBookTree: true,
          autoNumbering: true,
          pathLevelFormats: formats,
          remixerPathLookup: { nodesById, ordinalPathById },
        },
      ),
    ]),
  );
};

const formattedPaths = (pages: RemixerSubPage[]): Record<string, string> =>
  Object.fromEntries(
    buildBookPaths(pages, formats).map((p) => [p["@id"], p.formattedPath ?? ""]),
  );

describe("skip auto number", () => {
  it("blank index: the skipped page and its subtree are unnumbered, siblings close the gap", () => {
    const pages = book();
    expect(titles(pages)).toMatchObject({
      c1: "Chapter 1: Page c1",
      c2: "Page c2",
      "c2-1": "Page c2-1",
      "c2-1-1": "Page c2-1-1",
      c3: "Chapter 2: Page c3",
    });
    expect(formattedPaths(pages)).toMatchObject({
      c2: "",
      "c2-1": "",
      "c2-1-1": "",
      c3: "Chapter 2",
    });
  });

  it("user index: the skipped page shows the level prefix plus its index; subtree stays unnumbered", () => {
    const pages = book({ formattedPathIndex: "A1" });
    expect(titles(pages)).toMatchObject({
      c2: "Chapter A1: Page c2",
      "c2-1": "Page c2-1",
      c3: "Chapter 2: Page c3",
    });
    expect(formattedPaths(pages)).toMatchObject({
      c2: "Chapter A1",
      "c2-1": "",
    });
  });

  it("a descendant's own override still wins", () => {
    const pages = book().map((p) =>
      p["@id"] === "c2-1"
        ? { ...p, formattedPathOverride: true, formattedPath: "X.1" }
        : p,
    );
    expect(titles(pages)["c2-1"]).toBe("X.1: Page c2-1");
    // ...and its subtree inherits the override rather than the skip.
    expect(titles(pages)["c2-1-1"]).toBe("X.1.1: Page c2-1-1");
  });
});
