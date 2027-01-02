import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import errors from "../conductor-errors.js";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";
process.env.OPENAI_API_KEY = "test";
process.env.STRIPE_SECRET_KEY = "test";

const { default: tasks } = await import("./tasks.js");
const { default: users } = await import("./users.js");
const { default: Task } = await import("../models/task.js");
const { default: Project } = await import("../models/project.js");

const projectA = "project001";
const projectB = "project002";
const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const sharedMember = "33333333-3333-4333-8333-333333333333";
const parent = "localParent00001";
const child = "localChild000001";
const dependency = "localDependency1";
const foreign = "otherProject0001";
const missing = "missingTask00001";
const orgID = process.env.ORG_ID;

let db: MongoMemoryServer;
before(async () => {
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri(), { autoIndex: false, autoCreate: false });
  await Project.collection.insertMany([
    { orgID, projectID: projectA, title: "A", status: "open", visibility: "private", members: [alice, sharedMember] },
    { orgID, projectID: projectB, title: "B", status: "open", visibility: "private", members: [bob, sharedMember] },
  ]);
});

after(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

function task(taskID: string, projectID = projectA) {
  return { orgID, projectID, taskID, title: taskID, createdBy: projectID === projectA ? alice : bob };
}

beforeEach(async () => {
  await Task.deleteMany({});
  await Task.create([task(parent), task(dependency), task(foreign, projectB)]);
});

// The legacy handlers finish via res.send. Use MongoDB for all lookups and writes.
function call(handler: (req: any, res: any) => unknown, fields: object, uuid = alice) {
  const decoded = { uuid };
  const req = { user: { decoded, roles: [] }, decoded, body: fields, query: fields };
  return new Promise<any>((resolve, reject) => {
    Promise.resolve(handler(req, { send: resolve })).catch(reject);
  });
}

describe("task project boundaries", () => {
  it("keeps private tasks inaccessible directly and through task creation", async () => {
    assert.equal((await call(tasks.getTask, { taskID: foreign })).err, true);
    const create = (links: object) => call(tasks.createTask, { projectID: projectA, title: "New", ...links });
    const denied = await create({ parent: missing });
    assert.deepEqual(denied, { err: true, errMsg: errors.err11 });
    assert.deepEqual(await create({ parent: foreign }), denied);
    assert.deepEqual(await create({ dependencies: [foreign] }), denied);
    assert.deepEqual(await create({ dependencies: [dependency, missing] }), denied);
    assert.deepEqual(await create({ parent, dependencies: [dependency, foreign] }), denied);
    assert.equal(await Task.countDocuments(), 3);
  });

  it("keeps projects separate even when a member can read both tasks", async () => {
    assert.equal((await call(tasks.getTask, { taskID: foreign }, sharedMember)).err, false);
    const result = await call(tasks.createTask, {
      projectID: projectA, title: "New", parent: foreign,
    }, sharedMember);
    assert.deepEqual(result, { err: true, errMsg: errors.err11 });
    const edit = await call(tasks.updateTask, { taskID: parent, dependencies: [foreign] }, sharedMember);
    assert.deepEqual(edit, result);
    assert.equal(await Task.countDocuments(), 3);
  });

  it("rejects the whole edit using the stored project even if the caller supplies another one", async () => {
    const edit = { taskID: parent, projectID: projectB, title: "Changed", dependencies: [dependency, foreign] };
    const result = await call(tasks.updateTask, edit);
    assert.equal(result.err, true);
    assert.deepEqual(result, await call(tasks.updateTask, { ...edit, dependencies: [missing] }));
    const saved = await Task.findOne({ taskID: parent }).lean().orFail();
    assert.equal(saved.title, parent);
    assert.deepEqual(saved.dependencies, []);
  });

  it("allows local links, still enforces completion rules and permits clearing dependencies", async () => {
    const created = await call(tasks.createTask, { projectID: projectA, title: "Child", parent, dependencies: [dependency] });
    assert.equal(created.err, false);
    const { taskID } = created;
    const result = await call(tasks.getTask, { taskID });
    assert.equal(result.task.parent.taskID, parent);
    assert.equal(result.task.dependencies[0].taskID, dependency);
    assert.equal((await call(tasks.updateTask, { taskID: parent, status: "completed" })).errMsg, errors.err30);
    assert.equal((await call(tasks.updateTask, { taskID, status: "completed" })).errMsg, errors.err25);
    assert.equal((await call(tasks.updateTask, { taskID, dependencies: [] })).err, false);
    assert.equal((await call(tasks.updateTask, { taskID, status: "completed" })).err, false);
    assert.equal((await call(tasks.updateTask, { taskID: parent, status: "completed" })).err, false);
  });

  it("keeps valid blocking links and assigned task statuses within the project", async () => {
    await Task.create({ ...task(child), parent, assignees: [alice] });
    assert.equal((await call(tasks.updateTask, { taskID: child, dependencies: [parent] })).errMsg, errors.err27);
    assert.equal((await call(tasks.updateTask, { taskID: child, dependencies: [child] })).errMsg, errors.err31);
    assert.equal((await call(tasks.updateTask, { taskID: child, dependencies: [dependency] })).err, false);
    const detail = await call(tasks.getTask, { taskID: dependency });
    assert.equal(detail.task.blocking[0].taskID, child);
    const [assigned] = (await call(tasks.getUserTasks, {})).tasks;
    assert.equal(assigned.parent, parent);
    assert.deepEqual(assigned.dependencies, [dependency]);
    assert.equal(assigned.blocked, true);
    await call(tasks.updateTask, { taskID: dependency, status: "completed" });
    assert.equal((await call(tasks.getUserTasks, {})).tasks[0].blocked, false);
  });

  it("filters old cross-project links from individual, project and assigned task results", async () => {
    await Task.updateOne({ taskID: parent }, { dependencies: [dependency, foreign] });
    await Task.updateOne({ taskID: dependency }, { status: "completed", assignees: [alice], parent: foreign, dependencies: [foreign] });
    await Task.updateOne({ taskID: foreign }, { dependencies: [parent], parent });
    await Task.create({ ...task(child), parent, dependencies: [dependency, foreign] });

    const direct = await call(tasks.getTask, { taskID: dependency });
    assert.equal(direct.err, false);
    assert.ok(!direct.task.parent);
    const detail = await call(tasks.getTask, { taskID: parent });
    const list = await call(tasks.getProjectTasks, { projectID: projectA });
    assert.equal(JSON.stringify(list).includes(foreign), false);
    assert.ok(list.tasks.some((t: any) => t.taskID === dependency && !t.parent));
    for (const root of [detail.task, list.tasks.find((t: any) => t.taskID === parent)]) {
      assert.equal(JSON.stringify(root).includes(foreign), false);
      assert.equal(root.dependencies[0].taskID, dependency);
      assert.equal(root.subtasks.length, 1);
      assert.equal(root.subtasks[0].taskID, child);
      assert.equal(root.subtasks[0].dependencies[0].taskID, dependency);
      assert.deepEqual(root.blocking, []);
    }
    const assigned = await call(tasks.getUserTasks, {});
    assert.equal(assigned.tasks[0].blocked, false);
    assert.equal(JSON.stringify(assigned).includes(foreign), false);
  });

  it("stops recursive traversal at a project boundary, even if another local task follows it", async () => {
    await Task.updateOne({ taskID: foreign }, { parent });
    await Task.create({ ...task(child), parent: foreign });
    const { task: root } = await call(tasks.getTask, { taskID: parent });
    assert.deepEqual(root.subtasks, []);
    const { tasks: roots } = await call(tasks.getProjectTasks, { projectID: projectA });
    assert.deepEqual(roots.find((t: any) => t.taskID === parent).subtasks, []);
    assert.ok(roots.some((t: any) => t.taskID === child && !t.parent));
  });

  it("ignores a foreign subtask and dependency when completing an existing task", async () => {
    await Task.updateOne({ taskID: foreign }, { parent });
    await Task.updateOne({ taskID: parent }, { dependencies: [foreign] });
    assert.equal((await call(tasks.updateTask, { taskID: parent, status: "completed" })).err, false);
    assert.equal((await Task.findOne({ taskID: parent }))?.status, "completed");
  });

  it("limits cascading assignments and deletion to local subtasks", async (t) => {
    t.mock.method(users, "getUserEmails", async () => []);
    await Task.create({ ...task(child), parent });
    await Task.updateOne({ taskID: foreign }, { parent });
    const fields = { taskID: parent, subtasks: true, assignee: alice };
    for (const handler of [tasks.addTaskAssignee, tasks.assignAllMembersToTask]) {
      assert.equal((await call(handler, fields)).err, false);
      assert.equal(await Task.countDocuments({ assignees: alice, projectID: projectA }), 2);
      assert.equal(await Task.countDocuments({ assignees: alice, projectID: projectB }), 0);
      await Task.updateOne({ taskID: foreign }, { assignees: [alice] });
      assert.equal((await call(tasks.removeTaskAssignee, fields)).err, false);
      assert.equal(await Task.countDocuments({ assignees: alice, projectID: projectB }), 1);
      await Task.updateOne({ taskID: foreign }, { assignees: [] });
    }
    assert.equal((await call(tasks.deleteTask, { taskID: parent })).err, false);
    assert.equal(await Task.countDocuments({ taskID: { $in: [parent, child] } }), 0);
    assert.equal(await Task.countDocuments({ taskID: foreign }), 1);
  });
});
