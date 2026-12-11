import { it } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { insightsMessageSchema, insightsMessageContent, normalizeInsightsScreenshots } from "./insightsScreenshots.js";
import { readFileSync } from "node:fs";

const screenshot = async () => ({ name: "screen.png", dataUrl: `data:image/png;base64,${(await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "white" } }).png().toBuffer()).toString("base64")}` });
it("accepts image-only messages and sends bounded image blocks to the model", async () => {
  const image = await screenshot();
  assert.equal(insightsMessageSchema.safeParse({ message: "", screenshots: [image] }).success, true);
  const images = await normalizeInsightsScreenshots([image]);
  const metadata = await sharp(Buffer.from(images[0].dataUrl.split(",")[1], "base64")).metadata();
  assert.equal(metadata.width, 1600); assert.equal(metadata.height, 800);
  assert.equal(metadata.format, "jpeg");
  const content = insightsMessageContent("What is wrong?", images);
  assert.ok(Array.isArray(content));
  assert.equal(content[0].type, "text"); assert.equal(content[1].type, "image_url");
  assert.equal(insightsMessageContent("Text only", []), "Text only");
});
it("rejects external URLs, invalid images, excessive attachments and empty messages", async () => {
  const image = await screenshot();
  assert.equal(insightsMessageSchema.safeParse({ message: "" }).success, false);
  assert.equal(insightsMessageSchema.safeParse({ message: "x", screenshots: Array(4).fill(image) }).success, false);
  await assert.rejects(normalizeInsightsScreenshots([{ name: "remote", dataUrl: "https://example.com/private.png" }]));
  await assert.rejects(normalizeInsightsScreenshots([{ name: "fake.png", dataUrl: "data:image/png;base64,bm90IGFuIGltYWdl" }]));
});
it("parses the larger screenshot body only after superadmin authorization", () => {
  const source = readFileSync(new URL("../api.js", import.meta.url), "utf8");
  const route = source.slice(source.indexOf('router.route("/agent/admin/chat")')).split("\n")[0];
  assert.match(route, /\.post\(\.\.\.insightsAdminAuth, express\.json\(\{ limit: "9mb" \}\)/);
});
