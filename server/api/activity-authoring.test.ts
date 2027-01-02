import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Response } from "express";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";

const { default: Activity } = await import("../models/activity.js");
const { default: authoring } = await import("./activity-authoring.js");
let mongod: MongoMemoryServer;

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  // Use the real distinct query, including a migrated record with no listing flag.
  const records = [
    { subjects: ["Biology", "  ", "Chemistry"], includeInLibrary: true },
    { subjects: ["Biology", "History"] },
    { subjects: ["Unlisted"], includeInLibrary: false },
    { subjects: ["Unfinished"], pendingFirstSave: true },
    { subjects: ["Biology", "Private lab"], visibility: "private", createdBy: "owner", collaborators: ["coauthor"] },
    { subjects: ["Other private"], visibility: "private", createdBy: "other" },
    { subjects: ["Other campus"], orgID: "otherorg" },
    { subjects: ["Other campus private"], orgID: "otherorg", visibility: "private", createdBy: "owner" },
  ];
  await Activity.collection.insertMany(records.map((record, i) => ({
    activityID: String(i + 1), h5pContentID: i + 1, title: `Activity ${i + 1}`,
    orgID: "testorg", visibility: "public", dataClass: "synthetic", ...record,
  })));
});

after(async () => {
  await mongoose.disconnect();
  await mongod?.stop();
});

async function list(uuid: string, roles: { org: string; role: string }[] = []) {
  const req = { user: { decoded: { uuid }, roles } } as Parameters<typeof authoring.listActivitySubjects>[0];
  let result: unknown;
  let cacheControl: string | undefined;
  const res = {
    setHeader(name: string, value: string) {
      if (name === "Cache-Control") cacheControl = value;
      return this;
    },
    send(body: unknown) {
      result = body;
      return this;
    },
  } as Response;
  await authoring.listActivitySubjects(req, res);
  assert.equal(cacheControl, "private, no-store");
  return result;
}

describe("H5P subject suggestions", () => {
  const listed = ["Biology", "Chemistry", "History"];

  it("returns only listed public subjects for unrelated users, sorted and deduplicated", async () => {
    assert.deepEqual(await list("reader"), { err: false, subjects: listed });
  });

  it("adds only the private activities the caller owns or collaborates on", async () => {
    for (const uuid of ["owner", "coauthor"]) {
      assert.deepEqual(await list(uuid), { err: false, subjects: [...listed, "Private lab"] });
    }
  });

  it("honors LibreTexts staff access within the current organization", async () => {
    for (const role of ["support", "superadmin"]) {
      assert.deepEqual(await list("staff", [{ org: "libretexts", role }]), {
        err: false, subjects: [...listed, "Other private", "Private lab"],
      });
    }
    assert.deepEqual(await list("staff", [{ org: "testorg", role: "support" }]), { err: false, subjects: listed });
  });

  it("drops a private subject on the next request after collaboration ends", async () => {
    await Activity.updateOne({ createdBy: "other" }, { $set: { collaborators: ["temporary"] } });
    assert.deepEqual(await list("temporary"), { err: false, subjects: [...listed, "Other private"] });
    await Activity.updateOne({ createdBy: "other" }, { $set: { collaborators: [] } });
    assert.deepEqual(await list("temporary"), { err: false, subjects: listed });
  });
});
