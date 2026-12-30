import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.ORG_ID = "testorg";
process.env.LOG_LEVEL = "silent";

// Imported after env is set: the logger reads it at load time.
const { stripGuideContent } = await import("./remixer-service.js");

describe("stripGuideContent", () => {
  it("keeps entities in attributes escaped, so CXOne doesn't cut the tag", () => {
    const html =
      '<p><img alt="x&gt;0, y&lt;1 &amp; &quot;z&quot;" src="/@api/deki/files/1/a.png" /></p>';
    const out = stripGuideContent(html);
    assert.ok(out.includes('alt="x&gt;0, y&lt;1 &amp; &quot;z&quot;"'), out);
    assert.ok(out.includes('src="/@api/deki/files/1/a.png"'), out);
  });

  it("removes only the guide content and adds no document wrapper", () => {
    assert.equal(
      stripGuideContent(
        '<p>a&nbsp;&lt;&nbsp;b</p><div class="mt-guide-content"><p>x</p></div><p></p>',
      ),
      "<p>a&nbsp;&lt;&nbsp;b</p><p></p>",
    );
  });
});
