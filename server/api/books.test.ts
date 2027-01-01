import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, it, type TestContext } from "node:test";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";
// The books controller imports clients that validate their configuration on load.
process.env.OPENAI_API_KEY = "test";
process.env.STRIPE_SECRET_KEY = "test";

const { default: books } = await import("./books.js");
const { default: coAuthor } = await import("./co-author.js");
const { default: mail } = await import("./mail.js");
const { default: projects } = await import("./projects.js");
const { batchUpdateBookMetadataSchema, bulkUpdatePageTagsSchema } = await import("./validators/book.js");
const { default: BookService } = await import("./services/book-service.js");
const { default: LibraryService } = await import("./services/library-service.js");
const { default: Project } = await import("../models/project.js");
const { default: User } = await import("../models/user.js");

const user = { uuid: "member", centralID: "central-member", email: "member@example.org" };
const project = { projectID: "project001", members: [user.uuid], libreLibrary: "chem", libreCoverID: "123" };
const page = { id: "124", tags: ["example"] };

function fixture(t: TestContext, pages = [page]) {
  const caller = { ...user };
  const linked = { ...project };
  const query = (doc: object) => Object.assign(Promise.resolve(doc), {
    lean: async () => doc,
    orFail: async () => doc,
  });
  t.mock.method(User, "findOne", () => query(caller));
  const findProject = t.mock.method(Project, "findOne", () => query(linked));
  const access = t.mock.method(LibraryService.prototype, "checkLibraryAccess", async () => [
    { id: caller.uuid, centralID: caller.centralID, hasAccess: true },
  ]);
  const toc = t.mock.method(BookService.prototype, "getBookTOCNew", async () => ({
    id: "123", children: pages.map(({ id }) => ({ id, children: [] })),
  }));
  t.mock.method(BookService.prototype, "getAllPageOverviews", async () => []);
  t.mock.method(BookService.prototype, "getAllPageTags", async () => []);
  const write = t.mock.method(BookService.prototype, "updatePageDetails", async () => [null, true]);
  return { caller, linked, access, toc, write, findProject };
}

// Exercise the actual SSE job with an unconnected socket and no external writes.
function jobFixture(t: TestContext, pages = [page]) {
  const mocks = fixture(t, pages);
  const statuses: string[] = [];
  const updateJob = t.mock.method(Project, "updateOne",
    async (_filter: unknown, changes: { $set?: Record<string, unknown> }) => {
      const status = changes.$set?.["batchUpdateJobs.$[job].status"];
      if (typeof status === "string") statuses.push(status);
    },
  );
  t.mock.method(BookService.prototype, "getBookRecord", async () => ({ title: "Chemistry" }));
  const notify = t.mock.method(mail, "sendBatchBookUpdateFinished", async () => {});
  return { ...mocks, statuses, updateJob, notify };
}

async function request(
  handler: (req: any, res: any) => unknown,
  { pages = [page], pageID = "chem-124" } = {},
) {
  const req = Object.assign(new IncomingMessage(new Socket()), {
    user: { decoded: { uuid: user.uuid } },
    params: { bookID: "chem-123", projectID: project.projectID, pageID },
    query: { coverPageID: "chem-123" },
    body: { pages, tags: page.tags },
  });
  const res = Object.assign(new ServerResponse(req), {
    body: undefined as unknown,
    status(code: number) { res.statusCode = code; return this; },
    send(body: unknown) { this.body = body; return this; },
  });
  try {
    await handler(req, res);
    return res;
  } finally {
    res.emit("close");
    req.socket.destroy();
  }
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

  it("requires nonempty batches of unique, canonical numeric page IDs for both routes", () => {
    for (const schema of [batchUpdateBookMetadataSchema, bulkUpdatePageTagsSchema]) {
      const accepts = (pages: unknown[]) => schema.safeParse({
        params: { bookID: "chem-123" }, body: { pages },
      }).success;
      assert.ok(accepts([page, { ...page, id: "125" }]));
      assert.equal(accepts([]), false);
      assert.equal(accepts([page, page]), false);
      for (const id of ["", "0", "0124", "-1", "1.2", "124x", " 124", "9007199254740993", 124]) {
        assert.equal(accepts([{ ...page, id }]), false, String(id));
      }
    }
  });

  it("denies foreign and mixed batches before creating a job or writing any pages", async (t) => {
    const { write, updateJob } = jobFixture(t);
    const foreign = { ...page, id: "999" };
    for (const pages of [[foreign], [page, foreign]]) {
      assert.equal((await request(books.bulkUpdatePageTags, { pages })).statusCode, 403);
      assert.equal((await request(coAuthor.batchUpdateBookMetadata, { pages })).statusCode, 403);
    }
    assert.equal(updateJob.mock.callCount(), 0);
    assert.equal(write.mock.callCount(), 0);
  });

  it("rejects non-string lookup values before querying for a project", async (t) => {
    const { findProject } = fixture(t);
    const service = new BookService({ bookID: "chem-123" });
    // Runtime callers can supply values outside the TypeScript signature.
    for (const invalid of [null, {}, [project.projectID], 123, ""]) {
      assert.equal(await service.canAccessPage(user.uuid, page.id, invalid as unknown as string), false);
    }
    assert.equal(findProject.mock.callCount(), 0);
  });

  it("uses exact book identifiers when no project ID is provided", async (t) => {
    const { findProject } = fixture(t);
    const service = new BookService({ bookID: "chem-123" });
    assert.equal(await service.canAccessPage(user.uuid, page.id), true);
    assert.deepEqual(findProject.mock.calls[0].arguments[0], {
      libreLibrary: { $eq: "chem" },
      libreCoverID: { $eq: "123" },
    });
  });

  it("rechecks the original project, caller and page before a metadata write", async (t) => {
    const { statuses, findProject, access, toc, write, notify } = jobFixture(t);
    const edit = { ...page, summary: "New summary" };
    await request(coAuthor.batchUpdateBookMetadata, { pages: [edit] });
    assert.deepEqual(statuses, ["running", "completed"]);
    assert.deepEqual(findProject.mock.calls[1].arguments[0], {
      projectID: { $eq: project.projectID },
      libreLibrary: { $eq: "chem" },
      libreCoverID: { $eq: "123" },
    });
    assert.equal(access.mock.callCount(), 2);
    assert.deepEqual(toc.mock.calls[1].arguments, [{ includeRestricted: true, cache: false }]);
    assert.deepEqual(write.mock.calls[0].arguments, [edit.id, edit.summary, edit.tags]);
    assert.equal(notify.mock.callCount(), 1);
  });

  it("stops a queued job if a page moves out of the book", async (t) => {
    const { statuses, toc, write, notify } = jobFixture(t);
    toc.mock.mockImplementationOnce(async () => ({ id: "123", children: [] }), 1);
    await request(coAuthor.batchUpdateBookMetadata);
    assert.deepEqual(statuses, ["running", "failed"]);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(notify.mock.callCount(), 0);
  });

  it("stops before the next page if library access is revoked mid-job", async (t) => {
    const pages = [page, { ...page, id: "125" }];
    const { statuses, access, write, notify, updateJob } = jobFixture(t, pages);
    write.mock.mockImplementation(async () => {
      access.mock.mockImplementation(async () => []);
      return [null, true];
    });
    await request(coAuthor.batchUpdateBookMetadata, { pages });
    assert.deepEqual(statuses, ["running", "failed"]);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(write.mock.calls[0].arguments[0], page.id);
    const finalUpdate = updateJob.mock.calls.at(-1)?.arguments[1]?.$set;
    assert.equal(finalUpdate?.["batchUpdateJobs.$[job].successfulMetaPages"], 1);
    assert.equal(finalUpdate?.["batchUpdateJobs.$[job].failedMetaPages"], 1);
    assert.equal(notify.mock.callCount(), 0);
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

  it("checks the full batch once and reports individual tag write failures", async (t) => {
    const pages = [page, { ...page, id: "125" }];
    const { toc, write } = fixture(t, pages);
    write.mock.mockImplementationOnce(async (): Promise<["internal", boolean]> => ["internal", false]);
    const res = await request(books.bulkUpdatePageTags, { pages });
    assert.deepEqual(res.body, { err: false, failed: 1, processed: 1 });
    assert.equal(toc.mock.callCount(), 1);
    assert.deepEqual(toc.mock.calls[0].arguments, [{ includeRestricted: true, cache: false }]);
    assert.equal(write.mock.callCount(), 2);
  });
});
