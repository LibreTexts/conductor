import { StrictMode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route } from "react-router-dom";
import { describe, it, expect, beforeEach, vi } from "vitest";
import EditH5P from "./Edit";

const EDITOR = "https://studio.example.test";

const api = vi.hoisted(() => ({
  getActivityForEditing: vi.fn(),
  getActivitySubjects: vi.fn(),
  getActivityEditorToken: vi.fn(),
  createActivity: vi.fn(),
  updateActivity: vi.fn(),
  deleteActivity: vi.fn(),
  cloneActivity: vi.fn(),
  searchActivityCollaborators: vi.fn(),
  addActivityCollaborator: vi.fn(),
  removeActivityCollaborator: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());
const config = vi.hoisted(() => ({ authoring: true, origin: "https://studio.example.test", verified: true, uuid: "o" }));

vi.mock("../../../api", () => ({ default: api }));
vi.mock("../../../context/NotificationContext", () => ({ useNotifications: () => ({ addNotification: notify }) }));
vi.mock("../../../hooks/useClientConfig", () => ({
  default: () => ({
    clientConfig: { h5p_embed_origin: config.origin, h5p_authoring_enabled: config.authoring },
    loading: false,
    isProduction: true,
  }),
}));
vi.mock("../../../state/hooks", () => ({
  useTypedSelector: (select: (state: any) => unknown) => select({ user: { uuid: config.uuid, verifiedInstructor: config.verified } }),
}));
vi.mock("usehooks-ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("usehooks-ts")>()),
  useMediaQuery: () => true,
}));

let location: { pathname: string } = { pathname: "" };
function renderAt(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  // StrictMode, as in src/index.tsx: it double-renders, which is what exposed
  // the form being emptied on load.
  return render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Route exact path={["/h5p/new", "/h5p/:activityID/edit"]} component={EditH5P} />
          <Route path="*" render={({ location: l }) => { location = l; return null; }} />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>
  );
}

/** The editor iframe, with a spy on what Conductor posts into it. */
function editorFrame() {
  const iframe = screen.getByTitle("H5P editor") as HTMLIFrameElement;
  const posted = vi.spyOn(iframe.contentWindow!, "postMessage");
  return { iframe, posted };
}

/** Delivers a message as if the H5P editor page sent it. */
function fromEditor(iframe: HTMLIFrameElement, data: Record<string, unknown>, origin = EDITOR) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source: iframe.contentWindow }));
  });
}

const sentOfType = (posted: { mock: { calls: unknown[][] } }, type: string): any[] =>
  posted.mock.calls.map((call) => call[0] as any).filter((m: any) => m?.type === type);

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  notify.mockReset();
  config.authoring = true;
  config.uuid = "o";
  config.origin = EDITOR;
  config.verified = true;
  api.getActivitySubjects.mockResolvedValue({ data: { subjects: ["Biology", "Chemistry"] } });
  api.getActivityEditorToken.mockResolvedValue({ data: { token: "create-token", expiresAt: "", ttlSeconds: 900 } });
  api.updateActivity.mockResolvedValue({ data: { err: false } });
  api.searchActivityCollaborators.mockResolvedValue({ data: { err: false, users: [] } });
});

describe("Create H5P", () => {
  it("does not reuse private subject suggestions when another user opens the editor", async () => {
    const client = new QueryClient();
    api.getActivitySubjects.mockResolvedValue({ data: { subjects: ["Private lab"] } });
    const first = renderAt("/h5p/new", client);
    await screen.findByRole("option", { name: "Private lab" });
    first.unmount();

    config.uuid = "second";
    api.getActivitySubjects.mockResolvedValue({ data: { subjects: ["Biology"] } });
    renderAt("/h5p/new", client);
    expect(screen.queryByRole("option", { name: "Private lab" })).not.toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Biology" })).toBeInTheDocument();
  });

  it("frames the new-activity editor and answers its ready with a token, only from the editor's origin", async () => {
    renderAt("/h5p/new");
    const { iframe, posted } = editorFrame();
    expect(iframe.getAttribute("src")).toBe(`${EDITOR}/h5p/new/edit`);

    fromEditor(iframe, { type: "ready", mode: "new" }, "https://evil.example.test");
    await new Promise((r) => setTimeout(r, 20));
    expect(api.getActivityEditorToken).not.toHaveBeenCalled();

    fromEditor(iframe, { type: "ready", mode: "new" });
    await waitFor(() => expect(posted).toHaveBeenCalledWith({ type: "token", token: "create-token" }, EDITOR));
    expect(api.getActivityEditorToken).toHaveBeenCalledWith(undefined);
  });

  it("requires a subject before anything is created", async () => {
    renderAt("/h5p/new");
    const { iframe } = editorFrame();
    fromEditor(iframe, { type: "loaded", title: "", displayOptions: { frame: true, download: true, embed: true, copyright: true } });
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("Choose a subject before saving.")).toBeInTheDocument();
    expect(api.createActivity).not.toHaveBeenCalled();
  });

  it("creates the activity, hands the editor its edit token, saves, then records what was saved", async () => {
    api.createActivity.mockResolvedValue({ data: { activity: { activityID: "31484", h5pContentID: 31484 }, token: "edit-token", expiresAt: "", ttlSeconds: 900 } });
    renderAt("/h5p/new");
    const { iframe, posted } = editorFrame();
    fromEditor(iframe, { type: "loaded", title: "", displayOptions: { frame: true, download: true, embed: true, copyright: true } });
    fromEditor(iframe, { type: "title", title: "Cell basics" });
    await screen.findByRole("option", { name: "Biology" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Subject/ }), "Biology");
    await userEvent.click(screen.getByRole("checkbox", { name: /Allow download/ }));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(sentOfType(posted, "save")).toHaveLength(1));
    expect(api.createActivity).toHaveBeenCalledWith(expect.objectContaining({ subjects: ["Biology"], visibility: "private" }));
    const tokenIndex = posted.mock.calls.findIndex(([m]) => (m as any).token === "edit-token");
    const saveIndex = posted.mock.calls.findIndex(([m]) => (m as any).type === "save");
    expect(tokenIndex).toBeGreaterThan(-1);
    expect(tokenIndex).toBeLessThan(saveIndex);
    const save = sentOfType(posted, "save")[0];
    expect(save.displayOptions).toEqual({ frame: true, download: false, embed: true, copyright: true });

    fromEditor(iframe, { type: "saved", requestId: save.requestId, contentId: "31484", title: "Cell basics", library: "H5P.MultiChoice 1.16", license: "CC BY", licenseVersion: "4.0", authors: [{ name: "Ada" }] });
    await waitFor(() => expect(api.updateActivity).toHaveBeenCalled());
    expect(api.updateActivity).toHaveBeenCalledWith("31484", expect.objectContaining({
      subjects: ["Biology"],
      contentSaved: expect.objectContaining({ title: "Cell basics", library: "H5P.MultiChoice 1.16", license: "CC BY" }),
    }));
    await waitFor(() => expect(location.pathname).toBe("/h5p/31484/edit"));
    expect(screen.getByTitle("H5P editor")).toBe(iframe);
    expect(notify).toHaveBeenCalledWith({ type: "success", message: "Activity saved." });
    // The new activity's record loads once it has an id, without reloading the editor.
    await waitFor(() => expect(api.getActivityForEditing).toHaveBeenCalledWith("31484"));
    expect(screen.getByTitle("H5P editor")).toBe(iframe);
  });

  it("is unavailable when authoring is switched off for this deployment", async () => {
    config.authoring = false;
    renderAt("/h5p/new");
    expect(await screen.findByText("The H5P editor isn't available")).toBeInTheDocument();
    expect(screen.queryByTitle("H5P editor")).toBeNull();
  });

  it("is open to verified instructors only, and asks for no token otherwise", async () => {
    config.verified = false;
    renderAt("/h5p/new");
    expect(await screen.findByText("Creating H5P activities is open to verified instructors")).toBeInTheDocument();
    expect(screen.queryByTitle("H5P editor")).toBeNull();
    expect(api.getActivityEditorToken).not.toHaveBeenCalled();
  });
});

describe("Edit H5P", () => {
  const editable = (role: "owner" | "collaborator" | "staff") => ({
    data: {
      activity: {
        activityID: "101", h5pContentID: 101, title: "Regulations on Fintech", subjects: ["Business"], tags: ["fintech"],
        language: "en", visibilityLevel: "public", license: { name: "CC BY", version: "4.0" }, h5pAuthors: JSON.stringify([{ name: "Sophie K" }]),
        updatedAt: "2026-10-24T15:12:00.000Z",
      },
      role,
      people: [{ uuid: "o", name: "Sophie K", role: "owner" }, { uuid: "c", name: "Jake Turner", role: "collaborator" }],
    },
  });

  it("frames the activity's editor, requests an edit token, and shows owner-only delete", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    api.getActivityEditorToken.mockResolvedValue({ data: { token: "edit-token", expiresAt: "", ttlSeconds: 900 } });
    renderAt("/h5p/101/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toBe(`${EDITOR}/h5p/101/edit`);
    fromEditor(iframe, { type: "ready", mode: "edit" });
    await waitFor(() => expect(api.getActivityEditorToken).toHaveBeenCalledWith("101"));
    expect(screen.getByText("Published")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete H5P activity" })).toBeInTheDocument();
    // The License section starts collapsed, as in the design.
    await userEvent.click(screen.getByRole("button", { name: /License and attribution/ }));
    expect(await screen.findByText(/Regulations on Fintech by Sophie K, is shared under a CC BY 4.0 license/)).toBeInTheDocument();
  });

  it("lets a collaborator who isn't a verified instructor edit", async () => {
    config.verified = false;
    api.getActivityForEditing.mockResolvedValue(editable("collaborator"));
    renderAt("/h5p/101/edit");
    expect(await screen.findByTitle("H5P editor")).toBeInTheDocument();
  });

  it("does not offer delete to a collaborator", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("collaborator"));
    renderAt("/h5p/101/edit");
    await screen.findByTitle("H5P editor");
    expect(screen.queryByRole("button", { name: "Delete H5P activity" })).toBeNull();
  });

  it("tells staff they edit with staff access and offers no delete", async () => {
    config.verified = false;
    api.getActivityForEditing.mockResolvedValue(editable("staff"));
    renderAt("/h5p/101/edit");
    await screen.findByTitle("H5P editor");
    expect(screen.getByText(/because you have LibreTexts staff access/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete H5P activity" })).toBeNull();
  });

  it("shows no staff notice to the owner", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    renderAt("/h5p/101/edit");
    await screen.findByTitle("H5P editor");
    expect(screen.queryByText("Editing with staff access")).toBeNull();
  });

  it("does not list the viewer as owner of an activity with no owner on record", async () => {
    const orphaned = editable("staff");
    orphaned.data.people = [];
    api.getActivityForEditing.mockResolvedValue(orphaned);
    renderAt("/h5p/101/edit");
    await screen.findByTitle("H5P editor");
    expect(screen.getAllByText("No owner on record").length).toBeGreaterThan(0);
    expect(screen.queryByText("You")).toBeNull();
  });

  it("refreshes the token when the editor says it is expiring", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    api.getActivityEditorToken.mockResolvedValue({ data: { token: "fresh-token", expiresAt: "", ttlSeconds: 900 } });
    renderAt("/h5p/101/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    const posted = vi.spyOn(iframe.contentWindow!, "postMessage");
    fromEditor(iframe, { type: "token-expiring" });
    await waitFor(() => expect(posted).toHaveBeenCalledWith({ type: "token", token: "fresh-token" }, EDITOR));
  });

  it("retries only the details when the content saved but the details did not", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    api.updateActivity.mockRejectedValueOnce(new Error("boom"));
    renderAt("/h5p/101/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    const posted = vi.spyOn(iframe.contentWindow!, "postMessage");
    fromEditor(iframe, { type: "loaded", title: "Regulations on Fintech", displayOptions: { frame: true, download: true, embed: true, copyright: true } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sentOfType(posted, "save")).toHaveLength(1));
    fromEditor(iframe, { type: "saved", requestId: sentOfType(posted, "save")[0].requestId, contentId: "101", title: "Regulations on Fintech", library: "H5P.InteractiveVideo 1.27" });
    expect(await screen.findByText("Your activity was saved, but its details were not. Try saving again.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateActivity).toHaveBeenCalledTimes(2));
    expect(sentOfType(posted, "save")).toHaveLength(1);
    expect(api.updateActivity.mock.calls[1][1]).toEqual(expect.objectContaining({ contentSaved: expect.objectContaining({ library: "H5P.InteractiveVideo 1.27" }) }));
  });

  it("keeps every subject of a migrated activity on save, and adds or removes them one at a time", async () => {
    const multi = editable("owner");
    multi.data.activity.subjects = ["Business", "Economics"];
    api.getActivityForEditing.mockResolvedValue(multi);
    renderAt("/h5p/101/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    const posted = vi.spyOn(iframe.contentWindow!, "postMessage");
    fromEditor(iframe, { type: "loaded", title: "Regulations on Fintech", displayOptions: { frame: true, download: true, embed: true, copyright: true } });

    await userEvent.click(await screen.findByRole("button", { name: "Remove subject Business" }));
    await screen.findByRole("option", { name: "Biology" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Subjects/ }), "Biology");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sentOfType(posted, "save")).toHaveLength(1));
    fromEditor(iframe, { type: "saved", requestId: sentOfType(posted, "save")[0].requestId, contentId: "101", title: "Regulations on Fintech", library: "H5P.InteractiveVideo 1.27", libraryTitle: "Interactive Video" });

    await waitFor(() => expect(api.updateActivity).toHaveBeenCalled());
    expect(api.updateActivity).toHaveBeenCalledWith("101", expect.objectContaining({
      subjects: ["Economics", "Biology"],
      contentSaved: expect.objectContaining({ libraryTitle: "Interactive Video" }),
    }));
  });

  it("explains a validation failure from the editor", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    renderAt("/h5p/101/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    const posted = vi.spyOn(iframe.contentWindow!, "postMessage");
    fromEditor(iframe, { type: "loaded", title: "x" });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sentOfType(posted, "save")).toHaveLength(1));
    fromEditor(iframe, { type: "save-failed", requestId: sentOfType(posted, "save")[0].requestId, reason: "validation" });
    expect(await screen.findByText(/The editor found problems with this activity/)).toBeInTheDocument();
    expect(api.updateActivity).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith({ type: "error", message: "Your activity could not be saved." });
  });

  it("fills the details from the saved record when an activity is opened", async () => {
    api.getActivityForEditing.mockResolvedValue({ data: { ...editable("owner").data, activity: { ...editable("owner").data.activity, description: "About fintech" } } });
    renderAt("/h5p/101/edit");
    expect(await screen.findByDisplayValue("About fintech")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove subject Business" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove tag fintech" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Public/ })).toBeChecked();
  });

  it("refetches the record after a save, so license and authors set in the editor show without a reload", async () => {
    const after = editable("owner");
    after.data.activity.license = { name: "CC BY-SA", version: "4.0" };
    after.data.activity.h5pAuthors = JSON.stringify([{ name: "Ada L" }]);
    api.getActivityForEditing.mockResolvedValueOnce(editable("owner")).mockResolvedValue(after);
    renderAt("/h5p/101/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    const posted = vi.spyOn(iframe.contentWindow!, "postMessage");
    fromEditor(iframe, { type: "loaded", title: "Regulations on Fintech", displayOptions: { frame: true, download: true, embed: true, copyright: true } });
    await userEvent.click(screen.getByRole("button", { name: /License and attribution/ }));
    expect(await screen.findByText(/by Sophie K, is shared under a CC BY 4.0 license/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sentOfType(posted, "save")).toHaveLength(1));
    fromEditor(iframe, { type: "saved", requestId: sentOfType(posted, "save")[0].requestId, contentId: "101", title: "Regulations on Fintech", library: "H5P.InteractiveVideo 1.27", license: "CC BY-SA", licenseVersion: "4.0", authors: [{ name: "Ada L" }] });
    expect(await screen.findByText(/by Ada L, is shared under a CC BY-SA 4.0 license/)).toBeInTheDocument();
    expect(api.getActivityForEditing).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith({ type: "success", message: "Activity saved." });
  });

  it("shows a copyable H5P ID in the details, and no ADAPT ID when there is none", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    renderAt("/h5p/101/edit");
    expect(await screen.findByRole("button", { name: "Copy H5P ID" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy ADAPT ID" })).toBeNull();
  });

  it("shows a copyable ADAPT ID when the activity has one", async () => {
    const withAdapt = editable("owner");
    withAdapt.data.activity = { ...withAdapt.data.activity, adaptID: "98765" } as typeof withAdapt.data.activity;
    api.getActivityForEditing.mockResolvedValue(withAdapt);
    renderAt("/h5p/101/edit");
    expect(await screen.findByRole("button", { name: "Copy ADAPT ID" })).toBeInTheDocument();
    expect(screen.getByText("98765")).toBeInTheDocument();
  });

  it("clones a saved public activity and opens the copy with a full page load", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    api.getActivityForEditing.mockResolvedValue(shared());
    api.cloneActivity.mockResolvedValue({ data: { activity: { activityID: "40001", h5pContentID: 40001 } } });
    renderAt("/h5p/abc123/edit");
    await userEvent.click(await screen.findByRole("button", { name: "Clone" }));
    expect(api.cloneActivity).toHaveBeenCalledWith("abc123");
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/h5p/40001/edit"));
    vi.unstubAllGlobals();
  });

  it("asks before cloning over unsaved changes, and creates nothing if the user keeps editing", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    api.getActivityForEditing.mockResolvedValue(shared());
    api.cloneActivity.mockResolvedValue({ data: { activity: { activityID: "40001", h5pContentID: 40001 } } });
    renderAt("/h5p/abc123/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;
    fromEditor(iframe, { type: "dirty", dirty: true });

    await userEvent.click(await screen.findByRole("button", { name: "Clone" }));
    const dialog = await screen.findByRole("dialog", { name: "Clone without saving?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.cloneActivity).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Clone" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clone" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/h5p/40001/edit"));
    // The user already agreed to lose the changes, so the reload must not ask again.
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    vi.unstubAllGlobals();
  });

  it("keeps the leave warning for edits made while a clean clone is pending", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    api.getActivityForEditing.mockResolvedValue(shared());
    let finish!: (v: unknown) => void;
    api.cloneActivity.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderAt("/h5p/abc123/edit");
    const iframe = (await screen.findByTitle("H5P editor")) as HTMLIFrameElement;

    await userEvent.click(await screen.findByRole("button", { name: "Clone" }));
    fromEditor(iframe, { type: "dirty", dirty: true });
    finish({ data: { activity: { activityID: "40001", h5pContentID: 40001 } } });
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/h5p/40001/edit"));

    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    // Cancelling that warning leaves the user here with a working button.
    await waitFor(() => expect(screen.getByRole("button", { name: "Clone" })).toBeEnabled());
    vi.unstubAllGlobals();
  });

  it.each(["owner", "collaborator"] as const)("offers Clone on a private activity to its %s", async (role) => {
    const record = editable(role);
    record.data.activity = { ...record.data.activity, visibilityLevel: "private" } as typeof record.data.activity;
    api.getActivityForEditing.mockResolvedValue(record);
    renderAt(`/h5p/${record.data.activity.activityID}/edit`);
    expect(await screen.findByRole("button", { name: "Clone" })).toBeInTheDocument();
  });

  it("offers staff no Clone on a private activity", async () => {
    const record = editable("staff");
    record.data.activity = { ...record.data.activity, visibilityLevel: "private" } as typeof record.data.activity;
    api.getActivityForEditing.mockResolvedValue(record);
    renderAt(`/h5p/${record.data.activity.activityID}/edit`);
    await screen.findByRole("button", { name: "Copy H5P ID" });
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
  });

  it("offers no Clone for an activity never saved", async () => {
    api.getActivityForEditing.mockResolvedValue(shared({ pendingFirstSave: true }));
    renderAt("/h5p/abc123/edit");
    await screen.findByRole("button", { name: "Copy H5P ID" });
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
  });

  it("offers no Clone to someone who is not a verified instructor", async () => {
    config.verified = false;
    api.getActivityForEditing.mockResolvedValue(shared());
    renderAt("/h5p/abc123/edit");
    await screen.findByRole("button", { name: "Copy H5P ID" });
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
  });

  it("links a clone to its source on Commons", async () => {
    api.getActivityForEditing.mockResolvedValue(shared({ clonedFrom: { activityID: "100", title: "Original quiz" } }));
    renderAt("/h5p/abc123/edit");
    expect(await screen.findByRole("link", { name: /Original quiz/ })).toHaveAttribute(
      "href",
      "https://commons.libretexts.org/interactive/100"
    );
  });

  // Distinct IDs, so a test fails if a link uses the wrong one: Commons pages
  // key on activityID, h5p-service URLs on h5pContentID.
  const shared = (overrides: Record<string, unknown> = {}) => {
    const record = editable("owner");
    record.data.activity = { ...record.data.activity, activityID: "abc123", h5pContentID: 31483, ...overrides } as typeof record.data.activity;
    return record;
  };

  it("offers embed code, the Commons page and the .h5p download for a public activity", async () => {
    api.getActivityForEditing.mockResolvedValue(shared());
    renderAt("/h5p/abc123/edit");
    expect(await screen.findByRole("button", { name: "Copy Embed Code" })).toBeInTheDocument();
    expect(screen.getByText((text) => text.includes(`src="${EDITOR}/h5p/31483/embed"`))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View on Commons/ })).toHaveAttribute(
      "href",
      "https://commons.libretexts.org/interactive/abc123"
    );
    const download = screen.getByRole("link", { name: /Download \.h5p/ });
    expect(download).toHaveAttribute("href", `${EDITOR}/h5p/download/31483`);
    expect(download).toHaveAttribute("target", "_blank");
  });

  it("offers embed code and download but no Commons link for an unlisted activity", async () => {
    api.getActivityForEditing.mockResolvedValue(shared({ visibilityLevel: "unlisted" }));
    renderAt("/h5p/abc123/edit");
    expect(await screen.findByRole("button", { name: "Copy Embed Code" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Download \.h5p/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /View on Commons/ })).toBeNull();
  });

  it("offers no sharing for a private activity, or one that has never been saved", async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ visibilityLevel: "private" }, /Make this activity Unlisted or Public and save/],
      [{ pendingFirstSave: true }, /Save this activity to get its embed code/],
    ];
    for (const [overrides, hint] of cases) {
      api.getActivityForEditing.mockResolvedValue(shared(overrides));
      const { unmount } = renderAt("/h5p/abc123/edit");
      expect(await screen.findByRole("button", { name: "Copy H5P ID" })).toBeInTheDocument();
      expect(screen.getByText(hint)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Copy Embed Code" })).toBeNull();
      expect(screen.queryByRole("link", { name: /Download \.h5p/ })).toBeNull();
      unmount();
    }
  });

  it("offers Copy on the attribution preview", async () => {
    api.getActivityForEditing.mockResolvedValue(editable("owner"));
    renderAt("/h5p/101/edit");
    await screen.findByTitle("H5P editor");
    await userEvent.click(screen.getByRole("button", { name: /License and attribution/ }));
    expect(await screen.findByRole("button", { name: "Copy Attribution" })).toBeInTheDocument();
  });

  it("shows one message for an activity the user cannot edit", async () => {
    api.getActivityForEditing.mockRejectedValue({ response: { status: 403 } });
    renderAt("/h5p/101/edit");
    expect(await screen.findByText("This activity isn't available to edit")).toBeInTheDocument();
  });
});
