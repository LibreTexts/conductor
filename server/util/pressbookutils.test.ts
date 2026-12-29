import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { PressBookScraper } from "./pressbookutils.js";

describe("PressBookScraper license list", () => {
  afterEach(() => mock.restoreAll());

  const load = async (...responses: Response[]) => {
    const fetchMock = mock.method(globalThis, "fetch", async () => responses.shift()!);
    const scraper = new PressBookScraper("https://example.pressbooks.pub/book", "dev") as any;
    const messages: string[] = [];
    let error: Error | undefined;
    await scraper
      .fetchLicenseTaxonomy("https://example.pressbooks.pub/book", (m: string) => messages.push(m))
      .catch((e: Error) => (error = e));
    return { error, messages, calls: fetchMock.mock.callCount(), terms: scraper.licenseTerms };
  };
  const fail = (status: number) => new Response("", { status });

  it("recovers when the retry succeeds", async () => {
    const { error, calls, terms } = await load(
      fail(503),
      Response.json([{ id: 25, slug: "cc-by", name: "CC BY" }]),
    );
    assert.equal(error, undefined);
    assert.equal(calls, 2);
    assert.equal(terms.byId.get(25)?.code, "cc-by");
  });

  it("stops the import when a temporary failure persists", async () => {
    for (const status of [503, 429]) {
      const { error } = await load(fail(status), fail(status));
      assert.match(error!.message, /license list/);
      mock.restoreAll();
    }
  });

  it("continues with a warning when the site has no license endpoint", async () => {
    const { error, messages } = await load(fail(404), fail(404));
    assert.equal(error, undefined);
    assert.match(messages[0], /license list/);
  });
});
