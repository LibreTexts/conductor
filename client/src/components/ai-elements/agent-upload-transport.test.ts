import axios, { type AxiosAdapter } from "axios";
import { expect, it } from "vitest";
import api from "../../api";

it("keeps FormData binary despite the platform-wide JSON POST default", async () => {
  const original = axios.defaults.headers.post["Content-Type"];
  axios.defaults.headers.post["Content-Type"] = "application/json";
  const originalAdapter = axios.defaults.adapter;
  let body: unknown, contentType: unknown;
  axios.defaults.adapter = (async config => {
    body = config.data; contentType = config.headers.get("Content-Type");
    return { data: { err: false }, status: 200, statusText: "OK", headers: {}, config };
  }) as AxiosAdapter;
  try {
    const form = new FormData(); const file = new File(["private"], "book.pdf", { type: "application/pdf" });
    form.append("files", file);
    await api.uploadAgentAttachments("project_assets", { projectID: "abcdefghij" }, form);
    expect(body).toBe(form); expect((body as FormData).get("files")).toBe(file);
    expect(contentType).toBe("multipart/form-data");
  } finally { axios.defaults.headers.post["Content-Type"] = original; axios.defaults.adapter = originalAdapter; }
});
