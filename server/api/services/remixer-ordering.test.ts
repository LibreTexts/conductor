import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { RemixerSubPageState } from "../../models/projectremixer.js";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";

// Imported after env is set: the logger reads it at load time.
const { makeDraftSiblingComparator, planSiblingPlacements, getDisplayTitle } =
  await import("./remixer-service.js");

describe("publish title: Skip Auto Number", () => {
  const section = (extra: Partial<RemixerSubPageState>) =>
    ({
      "@id": "2",
      "@title": "Intro",
      title: "Intro",
      parentID: "1",
      pathNumber: ["1", "1"],
      formattedPath: "Section A1",
      skipAutoNumber: true,
      ...extra,
    }) as RemixerSubPageState;

  it("keeps a typed index under a skipped ancestor", () => {
    const page = section({ formattedPathIndex: "A1" });
    assert.equal(getDisplayTitle(page, false, false, true, true), "Section A1: Intro");
  });

  it("drops the number for a blank index under a skipped ancestor", () => {
    const page = section({ formattedPathIndex: "" });
    assert.equal(getDisplayTitle(page, false, false, true, true), "Intro");
  });

  it("drops the number for a non-skipped page under a skipped ancestor", () => {
    const page = section({ skipAutoNumber: false, formattedPath: "1.1" });
    assert.equal(getDisplayTitle(page, false, false, true, true), "Intro");
  });
});

// The publish job's final ordering pass: for each sibling group it plans
// "put page X right after page Y" calls (planSiblingPlacements, ordered by
// makeDraftSiblingComparator) and sends them to MindTouch in sequence. These
// tests apply the planned calls to a simulated library sibling list and check
// the order the library ends up in, starting from whatever order it had.
//
// The expected order is what the remixer tree shows: the draft's array order
// with Back Matter last (client BookContent/Dashboard.tsx `childrenByParent`).

const COVER = "100";
const FRONT_ID = "50";

type Spec = {
  id: string;
  title: string;
  skip?: boolean;
  parentID?: string;
  uri?: string;
  extra?: Partial<RemixerSubPageState>;
};

const makePage = (spec: Spec, pathNumber: string[]): RemixerSubPageState =>
  ({
    "@id": spec.id,
    "@title": spec.title,
    title: spec.title,
    "@href": "",
    "@subpages": false,
    article: "topic-guide",
    parentID: spec.parentID ?? COVER,
    namespace: "dev",
    "uri.ui": spec.uri ?? "",
    pathNumber,
    ...(spec.skip ? { skipAutoNumber: true } : {}),
    ...spec.extra,
  }) as RemixerSubPageState;

const cover = makePage({ id: COVER, title: "Book", parentID: "-1" }, []);

const isMatter = (s: Spec) => /^(front|back) matter$/i.test(s.title);

/**
 * pathNumber the way the client's computeRemixerOrdinalPathsMap assigns it.
 * Book's first layer: Front Matter "0"; a skipped chapter keeps its slot among
 * all chapters, a visible one its slot among visible ones; Back Matter is
 * visible count + 1. Nested groups: same skip rule, and with `continueFrom`
 * the visible count starts where the previous group at that level stopped.
 * This is what makes pathNumber unusable as a sort key.
 */
const numberRootLayer = (specs: Spec[]): RemixerSubPageState[] => {
  const chapters = specs.filter((s) => !isMatter(s));
  const visible = chapters.filter((s) => !s.skip);
  return specs.map((s) => {
    if (/^front matter$/i.test(s.title)) return makePage(s, ["0"]);
    if (/^back matter$/i.test(s.title))
      return makePage(s, [String(visible.length + 1)]);
    const slot = s.skip ? chapters.indexOf(s) + 1 : visible.indexOf(s) + 1;
    return makePage(s, [String(slot)]);
  });
};

const numberNestedGroup = (
  specs: Spec[],
  parentPath: string[],
  continueFrom = 0,
): RemixerSubPageState[] => {
  let raw = 0;
  let visible = continueFrom;
  return specs.map((s) => {
    raw += 1;
    if (!s.skip) visible += 1;
    return makePage(s, [...parentPath, String(s.skip ? raw : visible)]);
  });
};

/** Applies MindTouch "order after" calls to a sibling list of ids. */
const applyPlacements = (
  liveOrder: string[],
  placements: { pageId: string; afterId: string }[],
): string[] => {
  const list = [...liveOrder];
  for (const { pageId, afterId } of placements) {
    const from = list.indexOf(pageId);
    assert.notEqual(from, -1, `placement moves unknown page ${pageId}`);
    list.splice(from, 1);
    const anchor = list.indexOf(afterId);
    assert.notEqual(anchor, -1, `placement anchors on unknown page ${afterId}`);
    list.splice(anchor + 1, 0, pageId);
  }
  return list;
};

/**
 * Runs the planner for one sibling group.
 * @param draft The whole draft book in array order (ranks come from it).
 * @param group The sibling group to order (defaults to the draft's own pages).
 * @param liveOrder The library's current order of that group (ids).
 * @returns Titles in the order the library ends up in.
 */
const publishOrder = (
  draft: RemixerSubPageState[],
  {
    group = draft,
    parent = cover,
    liveOrder,
  }: {
    group?: RemixerSubPageState[];
    parent?: RemixerSubPageState;
    liveOrder?: string[];
  } = {},
): string[] => {
  const rank = new Map(draft.map((p, i) => [p["@id"], i]));
  const compare = makeDraftSiblingComparator(rank, parent, COVER);
  // Sibling lists reach the pass in processing order, so feed them reversed.
  const placements = planSiblingPlacements([...group].reverse(), compare);
  const start = liveOrder ?? [...group].reverse().map((p) => p["@id"]);
  const titleById = new Map(group.map((p) => [p["@id"], p["@title"]]));
  return applyPlacements(start, placements).map((id) => titleById.get(id)!);
};

const titles = (pages: RemixerSubPageState[]) => pages.map((p) => p["@title"]);

/** Every arrangement of `items` (small inputs only). */
const permutations = <T>(items: T[]): T[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(
          (rest) => [item, ...rest],
        ),
      );

describe("publish sibling order: the book's first layer", () => {
  it("no skipped chapters: draft order (same as pathNumber order)", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B" },
      { id: "3", title: "C" },
    ]);
    assert.deepEqual(publishOrder(draft), ["A", "B", "C"]);
  });

  it("a skipped chapter in the middle stays put, though its slot ties the next chapter", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
      { id: "3", title: "C" },
    ]);
    // The tie the old pathNumber ordering tripped on.
    assert.deepEqual(draft[1].pathNumber, draft[2].pathNumber);
    assert.deepEqual(publishOrder(draft), ["A", "B", "C"]);
  });

  it("a skipped first chapter stays first", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A", skip: true },
      { id: "2", title: "B" },
      { id: "3", title: "C" },
    ]);
    assert.deepEqual(publishOrder(draft), ["A", "B", "C"]);
  });

  it("a skipped last chapter stays last", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B" },
      { id: "3", title: "C", skip: true },
    ]);
    assert.deepEqual(publishOrder(draft), ["A", "B", "C"]);
  });

  it("consecutive skipped chapters keep their relative order", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
      { id: "3", title: "C", skip: true },
      { id: "4", title: "D", skip: true },
      { id: "5", title: "E" },
    ]);
    assert.deepEqual(publishOrder(draft), ["A", "B", "C", "D", "E"]);
  });

  it("every chapter skipped: draft order", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A", skip: true },
      { id: "2", title: "B", skip: true },
      { id: "3", title: "C", skip: true },
    ]);
    assert.deepEqual(publishOrder(draft), ["A", "B", "C"]);
  });

  it("skipped slots that invert against visible ones still give draft order", () => {
    // Slots: A=1 (skip), B=1, C=3 (skip), D=2. pathNumber order: A, B, D, C.
    const draft = numberRootLayer([
      { id: "1", title: "A", skip: true },
      { id: "2", title: "B" },
      { id: "3", title: "C", skip: true },
      { id: "4", title: "D" },
    ]);
    assert.deepEqual(
      draft.map((p) => p.pathNumber?.join(".")),
      ["1", "1", "3", "2"],
    );
    assert.deepEqual(publishOrder(draft), ["A", "B", "C", "D"]);
  });

  it("follows a reordered draft, not the original numbering", () => {
    // The user dragged C to the top; ids still reflect the old order.
    const draft = numberRootLayer([
      { id: "3", title: "C" },
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
    ]);
    assert.deepEqual(publishOrder(draft), ["C", "A", "B"]);
  });

  it("a single chapter needs no order call", () => {
    const draft = numberRootLayer([{ id: "1", title: "A", skip: true }]);
    const rank = new Map(draft.map((p, i) => [p["@id"], i]));
    const compare = makeDraftSiblingComparator(rank, cover, COVER);
    assert.deepEqual(planSiblingPlacements(draft, compare), []);
  });

  it("an empty group plans nothing", () => {
    const compare = makeDraftSiblingComparator(new Map(), cover, COVER);
    assert.deepEqual(planSiblingPlacements([], compare), []);
  });
});

describe("publish sibling order: Front and Back Matter", () => {
  const withMatter = (chapters: Spec[]): Spec[] => [
    { id: FRONT_ID, title: "Front Matter" },
    ...chapters,
    { id: "99", title: "Back Matter" },
  ];

  it("Front Matter first and Back Matter last around skipped chapters", () => {
    const draft = numberRootLayer(
      withMatter([
        { id: "1", title: "A" },
        { id: "2", title: "B", skip: true },
        { id: "3", title: "C" },
      ]),
    );
    assert.deepEqual(publishOrder(draft), [
      "Front Matter",
      "A",
      "B",
      "C",
      "Back Matter",
    ]);
  });

  it("Back Matter stays last even when its slot ties or trails a skipped chapter", () => {
    // Visible chapters: A only, so Back Matter = 2; B (skip) = 2, C (skip) = 3.
    const draft = numberRootLayer(
      withMatter([
        { id: "1", title: "A" },
        { id: "2", title: "B", skip: true },
        { id: "3", title: "C", skip: true },
      ]),
    );
    const back = draft.find((p) => p["@title"] === "Back Matter")!;
    assert.equal(back.pathNumber?.join("."), "2");
    assert.deepEqual(publishOrder(draft), [
      "Front Matter",
      "A",
      "B",
      "C",
      "Back Matter",
    ]);
  });

  it("Back Matter goes last wherever it sits in the draft array", () => {
    const specs: Spec[] = [
      { id: FRONT_ID, title: "Front Matter" },
      { id: "99", title: "Back Matter" },
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
    ];
    assert.deepEqual(publishOrder(numberRootLayer(specs)), [
      "Front Matter",
      "A",
      "B",
      "Back Matter",
    ]);
  });

  it("matter is recognised case-insensitively and with a numbering prefix", () => {
    const draft = numberRootLayer([
      { id: "99", title: "Back Matter" },
      { id: "1", title: "A" },
    ]).map((p) =>
      p["@id"] === "99" ? { ...p, "@title": "02: BACK MATTER", title: "02: BACK MATTER" } : p,
    );
    assert.deepEqual(publishOrder(draft), ["A", "02: BACK MATTER"]);
  });

  it("a page titled Back Matter below the first layer is an ordinary page", () => {
    // isBackMatterNode only matches the cover's own children.
    const chapter = makePage({ id: "1", title: "A" }, ["1"]);
    const group = numberNestedGroup(
      [
        { id: "11", title: "Back Matter", parentID: "1" },
        { id: "12", title: "A.1", parentID: "1" },
      ],
      ["1"],
    );
    const draft = [chapter, ...group];
    assert.deepEqual(publishOrder(draft, { group, parent: chapter }), [
      "Back Matter",
      "A.1",
    ]);
  });

  it("pages under a matter container use their fixed slots, not draft position", () => {
    const front = makePage({ id: FRONT_ID, title: "Front Matter" }, ["0"]);
    const base = "https://dev.libretexts.org/Book/00%3A_Front_Matter";
    const under = (id: string, title: string, leaf: string, slot: string[]) =>
      makePage({ id, title, parentID: FRONT_ID, uri: `${base}/${leaf}` }, slot);
    // Draft has them scrambled; defaults sort by their URL slot, the custom
    // page by its literal "01.01" slot, which falls between 01 and 02.
    const group = [
      under("53", "Licensing", "04%3A_Licensing", ["0"]),
      under("60", "Dedication", "01.01%3A_Dedication", ["01.01"]),
      under("52", "InfoPage", "02%3A_InfoPage", ["0"]),
      under("51", "TitlePage", "01%3A_TitlePage", ["0"]),
    ];
    group[1] = { ...group[1], addedItem: true } as RemixerSubPageState;
    const draft = [front, ...group];
    assert.deepEqual(publishOrder(draft, { group, parent: front }), [
      "TitlePage",
      "Dedication",
      "InfoPage",
      "Licensing",
    ]);
  });
});

describe("publish sibling order: nested groups", () => {
  const chapter = makePage({ id: "1", title: "Ch 1" }, ["1"]);
  const sections = (specs: Omit<Spec, "parentID">[], continueFrom = 0) =>
    numberNestedGroup(
      specs.map((s) => ({ ...s, parentID: "1" })),
      ["1"],
      continueFrom,
    );

  it("a skipped section keeps its place among its siblings", () => {
    const group = sections([
      { id: "11", title: "1.1" },
      { id: "12", title: "skip", skip: true },
      { id: "13", title: "1.2" },
    ]);
    assert.deepEqual(
      publishOrder([chapter, ...group], { group, parent: chapter }),
      ["1.1", "skip", "1.2"],
    );
  });

  it("with continued numbering, a skipped section is not pushed ahead of the others", () => {
    // Continuing from 4: visible sections get 5, 6; the skipped one keeps raw
    // slot 1, which would sort it first by pathNumber.
    const group = sections(
      [
        { id: "11", title: "first" },
        { id: "12", title: "second" },
        { id: "13", title: "skip", skip: true },
      ],
      4,
    );
    assert.deepEqual(
      group.map((p) => p.pathNumber?.join(".")),
      ["1.5", "1.6", "1.3"],
    );
    assert.deepEqual(
      publishOrder([chapter, ...group], { group, parent: chapter }),
      ["first", "second", "skip"],
    );
  });

  it("ranks come from the whole draft, so interleaved groups don't disturb each other", () => {
    const chapter2 = makePage({ id: "2", title: "Ch 2" }, ["2"]);
    const g1 = sections([
      { id: "11", title: "1.a" },
      { id: "12", title: "1.b", skip: true },
    ]);
    const g2 = numberNestedGroup(
      [
        { id: "21", title: "2.a", skip: true, parentID: "2" },
        { id: "22", title: "2.b", parentID: "2" },
      ],
      ["2"],
    );
    // Draft array interleaves the two groups' pages.
    const draft = [chapter, chapter2, g2[0], g1[0], g2[1], g1[1]];
    assert.deepEqual(publishOrder(draft, { group: g1, parent: chapter }), [
      "1.a",
      "1.b",
    ]);
    assert.deepEqual(publishOrder(draft, { group: g2, parent: chapter2 }), [
      "2.a",
      "2.b",
    ]);
  });
});

describe("publish sibling order: edge cases", () => {
  it("pages created by this run are ordered by their adopted live ids", () => {
    // The job swaps draft ids for live ones in place before the pass, so the
    // rank map is built from live ids; a fresh page sorts by draft position.
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "5001", title: "New", skip: true, extra: { addedItem: true } },
      { id: "2", title: "B" },
    ]);
    assert.deepEqual(publishOrder(draft), ["A", "New", "B"]);
  });

  it("pages without a live numeric id are left out of the plan", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "new-abc", title: "Pending" },
      { id: "2", title: "B" },
    ]);
    const rank = new Map(draft.map((p, i) => [p["@id"], i]));
    const compare = makeDraftSiblingComparator(rank, cover, COVER);
    const placements = planSiblingPlacements(draft, compare);
    assert.ok(placements.every((p) => p.pageId !== "new-abc" && p.afterId !== "new-abc"));
    assert.deepEqual(placements, [{ pageId: "2", afterId: "1" }]);
  });

  it("gaps from deleted draft pages don't change the order of the rest", () => {
    const all = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "Deleted" },
      { id: "3", title: "B", skip: true },
      { id: "4", title: "C" },
    ]);
    // Deleted pages stay in the draft array (so they hold a rank) but are not
    // in the final book's sibling groups.
    const group = all.filter((p) => p["@title"] !== "Deleted");
    assert.deepEqual(publishOrder(all, { group }), ["A", "B", "C"]);
  });

  it("pages missing from the draft go after ranked ones, ordered by slot", () => {
    const ranked = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
    ]);
    const stray = [
      makePage({ id: "8", title: "Stray 2" }, ["9"]),
      makePage({ id: "7", title: "Stray 1" }, ["3"]),
    ];
    const group = [...ranked, ...stray];
    assert.deepEqual(publishOrder(ranked, { group }), [
      "A",
      "B",
      "Stray 1",
      "Stray 2",
    ]);
  });

  it("a library already in draft order converges to the same order", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
      { id: "3", title: "C" },
    ]);
    const liveOrder = draft.map((p) => p["@id"]);
    assert.deepEqual(publishOrder(draft, { liveOrder }), titles(draft));
  });

  it("plans one call per page after the first, each anchored on its predecessor", () => {
    const draft = numberRootLayer([
      { id: "1", title: "A" },
      { id: "2", title: "B", skip: true },
      { id: "3", title: "C" },
      { id: "4", title: "D" },
    ]);
    const rank = new Map(draft.map((p, i) => [p["@id"], i]));
    const compare = makeDraftSiblingComparator(rank, cover, COVER);
    assert.deepEqual(planSiblingPlacements([...draft].reverse(), compare), [
      { pageId: "2", afterId: "1" },
      { pageId: "3", afterId: "2" },
      { pageId: "4", afterId: "3" },
    ]);
  });
});

describe("publish sibling order: exhaustive and randomized", () => {
  it("any starting library order ends in draft order (all 120 orders of 5 pages)", () => {
    const draft = numberRootLayer([
      { id: FRONT_ID, title: "Front Matter" },
      { id: "1", title: "A", skip: true },
      { id: "2", title: "B" },
      { id: "3", title: "C", skip: true },
      { id: "99", title: "Back Matter" },
    ]);
    for (const liveOrder of permutations(draft.map((p) => p["@id"]))) {
      assert.deepEqual(
        publishOrder(draft, { liveOrder }),
        ["Front Matter", "A", "B", "C", "Back Matter"],
        `from library order ${liveOrder.join(",")}`,
      );
    }
  });

  it("every skip pattern over 6 chapters, from every rotation of the library order", () => {
    const base: Spec[] = ["A", "B", "C", "D", "E", "F"].map((title, i) => ({
      id: String(i + 1),
      title,
    }));
    for (let mask = 0; mask < 1 << base.length; mask++) {
      const specs = base.map((s, i) => ({ ...s, skip: (mask & (1 << i)) !== 0 }));
      const draft = numberRootLayer(specs);
      const ids = draft.map((p) => p["@id"]);
      for (let r = 0; r < ids.length; r++) {
        const liveOrder = [...ids.slice(r), ...ids.slice(0, r)];
        assert.deepEqual(
          publishOrder(draft, { liveOrder }),
          titles(draft),
          `skip mask ${mask.toString(2)}, rotation ${r}`,
        );
      }
    }
  });

  it("random drafts (seeded): shuffled library, random skips, matter anywhere in the array", () => {
    // Small deterministic PRNG so a failure reproduces.
    let seed = 0x5eed;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const shuffle = <T>(items: T[]): T[] => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    };

    for (let run = 0; run < 500; run++) {
      const count = 1 + Math.floor(rand() * 12);
      const chapters: Spec[] = Array.from({ length: count }, (_, i) => ({
        id: String(1000 + i),
        title: `Ch${i}`,
        skip: rand() < 0.4,
      }));
      const specs: Spec[] = shuffle(chapters);
      if (rand() < 0.7) specs.unshift({ id: FRONT_ID, title: "Front Matter" });
      if (rand() < 0.7) {
        // Back Matter anywhere in the array; the tree still shows it last.
        const at = Math.floor(rand() * (specs.length + 1));
        specs.splice(at, 0, { id: "99", title: "Back Matter" });
      }
      const draft = numberRootLayer(specs);
      const expected = [
        ...draft.filter((p) => p["@title"] !== "Back Matter"),
        ...draft.filter((p) => p["@title"] === "Back Matter"),
      ].map((p) => p["@title"]);
      const liveOrder = shuffle(draft.map((p) => p["@id"]));
      assert.deepEqual(
        publishOrder(draft, { liveOrder }),
        expected,
        `run ${run}: draft ${titles(draft).join(",")} from ${liveOrder.join(",")}`,
      );
    }
  });

  it("the comparator is a consistent total order on any draft", () => {
    const draft = numberRootLayer([
      { id: FRONT_ID, title: "Front Matter" },
      { id: "1", title: "A", skip: true },
      { id: "2", title: "B" },
      { id: "99", title: "Back Matter" },
      { id: "3", title: "C", skip: true },
      { id: "4", title: "D" },
    ]);
    const rank = new Map(draft.map((p, i) => [p["@id"], i]));
    const compare = makeDraftSiblingComparator(rank, cover, COVER);
    for (const a of draft) {
      assert.equal(compare(a, a), 0, `${a["@title"]} vs itself`);
      for (const b of draft) {
        if (a === b) continue;
        const ab = Math.sign(compare(a, b));
        assert.notEqual(ab, 0, `${a["@title"]} and ${b["@title"]} tie`);
        assert.equal(ab, -Math.sign(compare(b, a)), `${a["@title"]}/${b["@title"]} not antisymmetric`);
        for (const c of draft) {
          if (compare(a, b) < 0 && compare(b, c) < 0) {
            assert.ok(compare(a, c) < 0, `${a["@title"]} < ${b["@title"]} < ${c["@title"]} not transitive`);
          }
        }
      }
    }
  });
});
