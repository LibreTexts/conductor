import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";
// The books controller imports clients that validate their configuration on load.
process.env.OPENAI_API_KEY = "test";
process.env.STRIPE_SECRET_KEY = "test";

const { default: books } = await import("./books.js");
const { default: coAuthor } = await import("./co-author.js");
const { default: projects } = await import("./projects.js");
const { default: BookService } = await import("./services/book-service.js");
const { default: LibraryService } = await import("./services/library-service.js");
const { default: Project } = await import("../models/project.js");
const { default: User } = await import("../models/user.js");

const user = { uuid: "member", centralID: "central-member", email: "member@example.org" };
const project = { projectID: "project001", members: [user.uuid], libreLibrary: "chem", libreCoverID: "123" };
const page = { id: "124", tags: ["example"] };

function fixture(t: TestContext) {
  const caller = { ...user };
  const linked = { ...project };
  const query = (doc: object) => Object.assign(Promise.resolve(doc), {
    lean: async () => doc,
    orFail: async () => doc,
  });
  t.mock.method(User, "findOne", () => query(caller));
  t.mock.method(Project, "findOne", () => query(linked));
  const access = t.mock.method(LibraryService.prototype, "checkLibraryAccess", async () => [
    { id: caller.uuid, centralID: caller.centralID, hasAccess: true },
  ]);
  const toc = t.mock.method(BookService.prototype, "getBookTOCNew", async () => ({
    id: "123", children: [{ id: page.id, children: [] }],
  }));
  t.mock.method(BookService.prototype, "getAllPageOverviews", async () => []);
  t.mock.method(BookService.prototype, "getAllPageTags", async () => []);
  const write = t.mock.method(BookService.prototype, "updatePageDetails", async () => [null, true]);
  return { caller, linked, access, toc, write };
}

async function request(
  handler: (req: any, res: any) => unknown,
  { pages = [page], pageID = "chem-124" } = {},
) {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    send(body: unknown) { this.body = body; return this; },
  };
  await handler({
    user: { decoded: { uuid: user.uuid } },
    params: { bookID: "chem-123", projectID: project.projectID, pageID },
    query: { coverPageID: "chem-123" },
    body: { pages, tags: page.tags },
  }, res);
  return res;
}

describe("book authoring permissions", () => {
  it("keeps the public listing filtered without requiring library access", async (t) => {
    const { access, toc } = fixture(t);
    assert.equal((await request(books.getBookTOC)).statusCode, 200);
    assert.deepEqual(toc.mock.calls[0].arguments, [{ includeRestricted: false }]);
    assert.equal(access.mock.callCount(), 0);
  });

  it("checks the current caller and linked library again after access is revoked", async (t) => {
    const { access, toc, write } = fixture(t);
    assert.equal((await request(books.getBookPagesDetails)).statusCode, 200);
    assert.deepEqual(access.mock.calls[0]?.arguments, [
      "chem", [{ uuid: user.uuid, centralID: user.centralID }],
    ]);
    assert.equal(toc.mock.callCount(), 1);

    access.mock.mockImplementation(async () => [
      { id: user.uuid, centralID: user.centralID, hasAccess: false },
    ]);
    const handlers = [
      books.getBookPagesDetails,
      books.getPageDetail,
      books.updatePageDetails,
      books.bulkUpdatePageTags,
      coAuthor.batchUpdateBookMetadata,
      coAuthor.batchGenerateAIMetadata,
      projects.getProjectToc,
    ];
    for (const handler of handlers) {
      const res = await request(handler);
      assert.equal(res.statusCode, 403, handler.name);
      assert.equal(Object.hasOwn(res.body as object, "toc"), false);
    }
    assert.equal(access.mock.callCount(), 1 + handlers.length);
    assert.equal(toc.mock.callCount(), 1);
    assert.equal(write.mock.callCount(), 0);
  });

  it("requires both a project member and a Central Identity account", async (t) => {
    const { linked, caller, access, toc } = fixture(t);
    linked.members = [];
    assert.equal((await request(books.getBookPagesDetails)).statusCode, 403);
    linked.members = [user.uuid];
    caller.centralID = "";
    assert.equal((await request(books.getBookPagesDetails)).statusCode, 403);
    assert.equal(access.mock.callCount(), 0);
    assert.equal(toc.mock.callCount(), 0);
  });

  it("denies missing or unrelated entitlement results before reading restricted pages", async (t) => {
    const { access, toc } = fixture(t);
    for (const result of [null, [], [{ id: "other", centralID: "other", hasAccess: true }]]) {
      access.mock.mockImplementation(async () => result);
      assert.equal((await request(books.getBookPagesDetails)).statusCode, 403);
      assert.equal(await new BookService({ bookID: "chem-123" }).canAccessPage(user.uuid, page.id), false);
    }
    assert.equal(toc.mock.callCount(), 0);
  });

  it("rejects a mixed batch before writing any tags, even for an entitled member", async (t) => {
    const { write } = fixture(t);
    const pages = [page, { ...page, id: "999" }];
    assert.equal((await request(books.bulkUpdatePageTags, { pages })).statusCode, 403);
    assert.equal((await request(coAuthor.batchUpdateBookMetadata, { pages })).statusCode, 403);
    assert.equal(write.mock.callCount(), 0);
  });

  it("checks both the library and page of a single-page edit", async (t) => {
    const { write } = fixture(t);
    assert.equal((await request(books.updatePageDetails, { pageID: "bio-124" })).statusCode, 403);
    assert.equal((await request(books.updatePageDetails, { pageID: "chem-999" })).statusCode, 403);
    assert.equal(write.mock.callCount(), 0);
    assert.equal((await request(books.updatePageDetails)).statusCode, 200);
    assert.deepEqual(write.mock.calls[0].arguments, [page.id, undefined, page.tags]);
  });

  it("allows an entitled member to update tags in bulk", async (t) => {
    const { write } = fixture(t);
    const res = await request(books.bulkUpdatePageTags);
    assert.deepEqual(res.body, { err: false, failed: 0, processed: 1 });
    assert.deepEqual(write.mock.calls[0].arguments, [page.id, undefined, page.tags]);
  });
});
