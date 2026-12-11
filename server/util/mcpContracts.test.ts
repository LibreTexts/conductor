import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { BOOTSTRAP_TOOLS } from "../mcp/bootstrap.js";
const BOOKS_MCP_TOOLS = BOOTSTRAP_TOOLS.filter(tool => tool.server_name === "Books MCP");
const PROJECTS_MCP_TOOLS = BOOTSTRAP_TOOLS.filter(tool => tool.server_name === "Projects MCP");
const INSIGHTS_MCP_TOOLS = BOOTSTRAP_TOOLS.filter(tool => tool.server_name === "Insights MCP");
import { zodValidatorToMcpInputSchema } from "../mcp/types.js";
import * as BookValidators from "../api/validators/book.js";
import * as SearchValidators from "../api/validators/search.js";
import * as ProjectValidators from "../api/validators/projects.js";
import * as ProjectFileValidators from "../api/validators/projectfiles.js";

const contracts = [
  ["books_search_commons_catalog", "/search/books-v2", SearchValidators.bookSearchSchema, "SearchValidators.bookSearchSchema"],
  ["books_browse_commons_catalog", "/commons/catalog", BookValidators.getCommonsCatalogSchema, "BookValidators.getCommonsCatalogSchema"],
  ["books_get_book_details", "/commons/book/:bookID", BookValidators.getWithBookIDParamSchema, "BookValidators.getWithBookIDParamSchema"],
  ["books_get_book_toc", "/commons/book/:bookID/toc", BookValidators.getWithBookIDParamSchema, "BookValidators.getWithBookIDParamSchema"],
  ["books_get_license_report", "/commons/book/:bookID/licensereport", BookValidators.getWithBookIDParamSchema, "BookValidators.getWithBookIDParamSchema"],
  ["books_find_project_by_book", "/project/find-by-book/:bookID", ProjectValidators.findByBookSchema, "ProjectValidators.findByBookSchema"],
  ["projects_list_my_projects", "/projects/all", ProjectValidators.userProjectListSchema, "ProjectValidators.userProjectListSchema"],
  ["projects_list_pinned_projects", "/projects/pinned", ProjectValidators.userProjectListSchema, "ProjectValidators.userProjectListSchema"],
  ["projects_list_recent_projects", "/projects/recent", ProjectValidators.userProjectListSchema, "ProjectValidators.userProjectListSchema"],
  ["projects_get_project_details", "/project", ProjectValidators.getProjectSchema, "ProjectValidators.getProjectSchema"],
  ["projects_get_project_team", "/project/:projectID/team", ProjectValidators.getProjectTeamSchema, "ProjectValidators.getProjectTeamSchema"],
  ["projects_list_project_files", "/project/:projectID/files/content/:folderID?", ProjectFileValidators.getProjectFolderContentsSchema, "ProjectFileValidators.getProjectFolderContentsSchema"],
] as const;

const httpTools = [...BOOKS_MCP_TOOLS, ...PROJECTS_MCP_TOOLS].filter(tool => tool.zodSchema);
const apiSource = readFileSync(new URL("../api.js", import.meta.url), "utf8");

describe("HTTP MCP tools share their endpoint validators", () => {
  it("covers every registered HTTP tool", () => {
    assert.deepEqual(httpTools.map((t) => t.name).sort(), contracts.map(([name]) => name).sort());
  });
  for (const [name, route, schema, reference] of contracts) {
    it(name, () => {
      const tool = httpTools.find((t) => t.name === name)!;
      assert.equal(tool.route, route);
      assert.equal(tool.zodSchema, schema, "MCP must reuse the API schema object, without extending it");
      // Guard the actual route wiring too, without booting the database-backed app.
      const routePath = route === "/project" ? "/project/:projectID?" : route;
      const start = apiSource.indexOf(`.route("${routePath}")`);
      assert.ok(start >= 0);
      const getHandler = apiSource.slice(start + `.route("${routePath}")`.length).split(/\.(?:route|post|put|delete|patch)\(/)[0];
      const escaped = reference.replace(/\./g, "\\.");
      assert.match(getHandler, new RegExp(`middleware\\.validateZod\\(\\s*${escaped}\\s*\\)`));
    });
  }

  it("exposes the real book-search query and preserves it through API validation", () => {
    const tool = httpTools.find((t) => t.name === "books_search_commons_catalog")!;
    assert.ok(tool.input_schema.properties.searchQuery);
    assert.equal(tool.input_schema.properties.search, undefined);
    assert.ok(!tool.input_schema.required.includes("limit"), "defaulted fields are optional inputs");
    const parsed = SearchValidators.bookSearchSchema.parse({ query: { searchQuery: "United States Government", library: "socialsci", limit: "5" } });
    assert.equal(parsed.query.searchQuery, "United States Government");
    assert.equal(parsed.query.library, "socialsci");
    assert.equal(parsed.query.limit, 5);
  });

  it("keeps the browse endpoint free of invented search fields", () => {
    const tool = httpTools.find((t) => t.name === "books_browse_commons_catalog")!;
    assert.equal(tool.input_schema.properties.search, undefined);
    assert.equal(tool.input_schema.properties.library, undefined);
  });

  it("requires a real book ID for details", () => {
    assert.throws(() => BookValidators.getWithBookIDParamSchema.parse({ params: { bookID: "United States Government" } }));
    assert.equal(BookValidators.getWithBookIDParamSchema.parse({ params: { bookID: "socialsci-12345" } }).params.bookID, "socialsci-12345");
  });

  it("preserves project query parameters and false team flags", () => {
    const details = ProjectValidators.getProjectSchema.parse({ query: { projectID: "1234567890", include: ["tags"] } });
    assert.deepEqual(details.query.include, ["tags"]);
    const team = ProjectValidators.getProjectTeamSchema.parse({ params: { projectID: "1234567890" }, query: { combine: "false", excludeCurrent: "1" } });
    assert.equal(team.query.combine, false);
    assert.equal(team.query.excludeCurrent, true);
    assert.throws(() => ProjectValidators.getProjectTeamSchema.parse({ params: { projectID: "1234567890" }, query: { combine: "invalid" } }));
  });
});

describe("schema conversion", () => {
  it("does not mistake a string query field for an Express query envelope", () => {
    for (const tool of INSIGHTS_MCP_TOOLS) {
      assert.equal(tool.input_schema.properties.query.type, "string");
      assert.deepEqual(tool.input_schema.required, ["query"]);
      const parsed = tool.zodSchema!.parse({ query: "Remixer help" }) as { limit: number };
      assert.equal(parsed.limit, 3);
      assert.throws(() => tool.zodSchema!.parse({ query: "help", limit: 100 }));
    }
  });
  it("flattens path and query inputs without adding fields", () => {
    const schema = zodValidatorToMcpInputSchema(z.object({ params: z.object({ id: z.string() }), query: z.object({ limit: z.number().default(10) }) }));
    assert.deepEqual(Object.keys(schema.properties).sort(), ["id", "limit"]);
    assert.deepEqual(schema.required, ["id"]);
  });
});
