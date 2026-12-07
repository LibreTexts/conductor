import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route } from "react-router-dom";
import { describe, it, expect, beforeEach, vi } from "vitest";
import ProjectTeam from "./index";

const api = vi.hoisted(() => ({
  getProject: vi.fn(),
  getAllProjectInvitations: vi.fn(),
  getAddableTeamMembers: vi.fn(),
  checkTeamLibraryAccess: vi.fn(),
}));
const http = vi.hoisted(() => ({ put: vi.fn(), post: vi.fn(), delete: vi.fn() }));
const globalError = vi.hoisted(() => vi.fn());
const currentUser = vi.hoisted(() => ({ uuid: "lead-1", email: "lead@school.edu", isSuperAdmin: false }));

vi.mock("../../../../api", () => ({ default: api }));
vi.mock("axios", () => ({ default: http }));
vi.mock("../../../../context/NotificationContext", () => ({ useNotifications: () => ({ addNotification: vi.fn() }) }));
vi.mock("../../../../context/ModalContext", () => ({
  useModals: () => ({ openModal: vi.fn(), closeModal: vi.fn(), closeAllModals: vi.fn() }),
}));
vi.mock("../../../../components/error/ErrorHooks", () => ({
  default: () => ({ handleGlobalError: globalError }),
}));
vi.mock("../../../../state/hooks", () => ({
  useTypedSelector: (select: (state: any) => unknown) =>
    select({ user: currentUser, org: { orgID: "libretexts" } }),
}));

const baseProject = {
  orgID: "libretexts",
  projectID: "P1",
  title: "Biology 101",
  leads: [{ uuid: "lead-1", firstName: "Lee", lastName: "Lead" }],
  liaisons: [],
  members: [{ uuid: "member-1", firstName: "Mo", lastName: "Member" }],
  auditors: [],
};

let location = { pathname: "" };
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/projects/P1/team"]}>
        <Route exact path="/projects/:id/team" component={ProjectTeam} />
        <Route path="*" render={({ location: l }) => { location = l; return null; }} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  Object.values(http).forEach((f) => f.mockReset());
  globalError.mockReset();
  currentUser.uuid = "lead-1";
  api.getProject.mockResolvedValue({ data: { project: baseProject } });
  api.getAllProjectInvitations.mockResolvedValue({ data: { invitations: [], total: 0 } });
  api.getAddableTeamMembers.mockResolvedValue({
    data: { users: [{ uuid: "new-1", firstName: "Nia", lastName: "New", emailDomain: "school.edu" }] },
  });
  http.put.mockResolvedValue({ data: { err: false } });
  http.post.mockResolvedValue({ data: { err: false } });
  http.delete.mockResolvedValue({ data: { err: false } });
});

describe("Project Team page", () => {
  it("lists the team and changes a member's role", async () => {
    const user = userEvent.setup();
    renderPage();

    const role = await screen.findByLabelText("Role for Mo Member");
    expect(screen.getByText("Lee Lead")).toBeInTheDocument();
    expect(screen.getByText("No pending invitations.")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Team sections" });
    expect(nav.querySelector('a[href="#team-invite"]')).toHaveTextContent("Invite By Email");

    await user.selectOptions(role, "auditor");
    await waitFor(() =>
      expect(http.put).toHaveBeenCalledWith("/project/P1/team/member-1/role", { newRole: "auditor" })
    );
    expect(globalError).not.toHaveBeenCalled();
  });

  it("removes a member", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Remove Mo Member" }));
    await waitFor(() => expect(http.delete).toHaveBeenCalledWith("/project/P1/team/member-1"));
  });

  it("searches for and adds a user", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(await screen.findByLabelText("Search users"), "Nia");
    await user.click(await screen.findByRole("button", { name: "Add Nia New to project" }));
    await waitFor(() => expect(http.post).toHaveBeenCalledWith("/project/P1/team", { uuid: "new-1" }));
  });

  it("surfaces an error reported in the response body", async () => {
    http.delete.mockResolvedValue({ data: { err: true, errMsg: "Nope" } });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Remove Mo Member" }));
    await waitFor(() => expect(globalError).toHaveBeenCalledWith(new Error("Nope")));
  });

  it("sends a non-admin back to the project page", async () => {
    currentUser.uuid = "member-1";
    renderPage();
    await waitFor(() => expect(location.pathname).toBe("/projects/P1"));
  });
});
