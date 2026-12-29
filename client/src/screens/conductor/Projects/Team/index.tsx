import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useHistory, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import {
  Avatar,
  Badge,
  Breadcrumb,
  Button,
  Heading,
  Input,
  Link as DavisLink,
  Pagination,
  Select,
  Skeleton,
  Switch,
  Text,
} from "@libretexts/davis-react";
import {
  IconArrowLeft,
  IconRefresh,
  IconSend,
  IconTrash,
  IconUserPlus,
  IconX,
} from "@tabler/icons-react";
import { AddableProjectTeamMember, User } from "../../../../types";
import { useTypedSelector } from "../../../../state/hooks";
import { useNotifications } from "../../../../context/NotificationContext";
import { useModals } from "../../../../context/ModalContext";
import useDocumentTitle from "../../../../hooks/useDocumentTitle";
import useProject from "../../../../hooks/useProject";
import useProjectPermissions from "../../../../hooks/useProjectPermissions";
import useProjectTeamLibraryAccess from "../../../../hooks/useProjectTeamLibraryAccess";
import useDebounce from "../../../../hooks/useDebounce";
import useGlobalError from "../../../../components/error/ErrorHooks";
import {
  isEmptyString,
  sortUsersByName,
  truncateString,
} from "../../../../components/util/HelperFunctions";
import { projectRoleOptions } from "../../../../components/util/ProjectHelpers";
import { extractEmailDomain } from "../../../../utils/misc";
import api from "../../../../api";
import ReSyncBookAccessModal, {
  ReSyncCascade,
} from "../../../../components/projects/ReSyncBookAccessModal";
import SectionCard from "../../../../components/projects/ProjectView/SectionCard";
import SectionNav from "../../../../components/projects/ProjectView/SectionNav";
import {
  CONTAINER_CLASSES,
  PAGE_CLASSES,
} from "../../../../components/projects/ProjectView/layout";

type TeamMember = User & { roleValue: string };

interface ProjectInvitation {
  inviteID: string;
  email: string;
  role: string;
  projectID: string;
}

const roleSelectOptions = projectRoleOptions.map((o) => ({
  value: o.value,
  label: o.text,
}));

const TEAM_SECTIONS = [
  { id: "team-members", label: "Current Team" },
  { id: "team-invite", label: "Invite By Email" },
  { id: "team-add", label: "Add By Name" },
];

const PAGE_SIZE = 5;
const ROW_CLASSES = "flex flex-wrap items-center gap-3 px-5 py-3";
const LIST_CLASSES = "m-0 list-none divide-y divide-neutral-200 p-0";

const EmptyRow = ({ children }: { children: string }) => (
  <Text as="p" size="sm" color="muted" className="m-0 px-5 py-4">
    {children}
  </Text>
);

/** Add, invite, re-role, and remove project team members. */
const ProjectTeam = () => {
  const { id: projectID } = useParams<{ id: string }>();
  const history = useHistory();
  const queryClient = useQueryClient();
  const { handleGlobalError } = useGlobalError();
  const { addNotification } = useNotifications();
  const { openModal, closeAllModals } = useModals();
  const { debounce } = useDebounce();
  const user = useTypedSelector((state) => state.user);

  const { project, isLoading } = useProject(projectID);
  const permissions = useProjectPermissions(project, user);
  const { access: teamLibraryAccess, invalidate: invalidateAccess } =
    useProjectTeamLibraryAccess(projectID, project?.libreLibrary);

  const [busy, setBusy] = useState(false);
  const [teamPage, setTeamPage] = useState(1);
  const [inviteEmail, setInviteEmail] = useState("");
  const [invitations, setInvitations] = useState<ProjectInvitation[]>([]);
  const [invitationsLoading, setInvitationsLoading] = useState(false);
  const [invitationPage, setInvitationPage] = useState(1);
  const [invitationPages, setInvitationPages] = useState(1);
  const [searchString, setSearchString] = useState("");
  const [includeOutsideOrg, setIncludeOutsideOrg] = useState(true);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<
    AddableProjectTeamMember[]
  >([]);

  useDocumentTitle(
    `LibreTexts Conductor | Projects | ${project?.title || "Project"} | Team`,
    true,
  );

  useEffect(() => {
    if (project && user?.uuid && !permissions.isAdmin) {
      history.replace(`/projects/${projectID}`);
    }
  }, [project, user?.uuid, permissions.isAdmin, history, projectID]);

  const userOrgDomain = useMemo(
    () => (user?.email ? extractEmailDomain(user.email) : ""),
    [user?.email],
  );
  const hasLibraryBook = !!(project?.libreLibrary && project?.libreCoverID);
  const refreshProject = () =>
    queryClient.invalidateQueries(["project", projectID]);

  const fetchInvitations = async (page = 1) => {
    try {
      setInvitationsLoading(true);
      const res = await api.getAllProjectInvitations(
        projectID,
        page,
        PAGE_SIZE,
      );
      setInvitations(res.data.invitations || []);
      setInvitationPages(Math.ceil(res.data.total / PAGE_SIZE));
      setInvitationPage(page);
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setInvitationsLoading(false);
    }
  };

  useEffect(() => {
    if (permissions.isAdmin) fetchInvitations();
    // Fetch once the user is known to be allowed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectID, permissions.isAdmin]);

  /** Runs a mutation with the shared busy flag and global error handling. */
  const run = async (action: () => Promise<void>) => {
    try {
      setBusy(true);
      await action();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setBusy(false);
    }
  };

  /** Legacy team endpoints report failures in the body with a 200. */
  const assertOk = (res: { data: { err?: boolean; errMsg?: string } }) => {
    if (res.data.err) throw new Error(res.data.errMsg);
  };

  const searchUsers = async (searchStr: string, includeOutside: boolean) => {
    try {
      setHasSearched(true);
      setSearchLoading(true);
      const res = await api.getAddableTeamMembers({
        projectID,
        searchString: searchStr,
        includeOutsideOrg: includeOutside,
      });
      if (res.data.err) throw new Error(res.data.errMsg);
      if (!Array.isArray(res.data.users))
        throw new Error("Invalid response from server.");
      setSearchResults(res.data.users);
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setSearchLoading(false);
    }
  };
  const searchUsersDebounced = debounce(
    (value: string, includeOutside: boolean) =>
      searchUsers(value, includeOutside),
    200,
  );

  const changeMemberRole = (memberUUID: string, newRole: string) =>
    run(async () => {
      if (isEmptyString(memberUUID) || isEmptyString(newRole))
        throw new Error("Invalid user UUID or role.");
      assertOk(
        await axios.put(`/project/${projectID}/team/${memberUUID}/role`, {
          newRole,
        }),
      );
      setSearchResults([]);
      await refreshProject();
    });

  const removeMember = (memberUUID: string) =>
    run(async () => {
      if (isEmptyString(memberUUID)) throw new Error("Invalid user UUID.");
      assertOk(await axios.delete(`/project/${projectID}/team/${memberUUID}`));
      setSearchResults([]);
      invalidateAccess();
      await refreshProject();
    });

  const addMember = (uuid: string) =>
    run(async () => {
      if (!uuid) throw new Error("Invalid user UUID.");
      assertOk(await axios.post(`/project/${projectID}/team`, { uuid }));
      invalidateAccess();
      await refreshProject();
      searchUsers(searchString, includeOutsideOrg);
    });

  const sendInvite = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      if (!inviteEmail) throw new Error("Please enter a valid email address");
      await api.createProjectInvitation(projectID, inviteEmail, "member");
      setInviteEmail("");
      await fetchInvitations();
      await refreshProject();
    });
  };

  const changeInvitationRole = (inviteID: string, role: string) =>
    run(async () => {
      if (isEmptyString(inviteID) || isEmptyString(role))
        throw new Error("Invalid invite ID or role.");
      await api.updateInvitationRole(inviteID, role);
      await fetchInvitations(invitationPage);
      await refreshProject();
    });

  const deleteInvitation = (inviteID: string) =>
    run(async () => {
      await api.deleteInvitation(inviteID);
      await fetchInvitations();
    });

  const reSyncAccess = (cascade: ReSyncCascade) =>
    run(async () => {
      assertOk(await api.reSyncProjectTeamBookAccess(projectID, cascade));
      invalidateAccess();
      addNotification({
        type: "success",
        message: "Successfully requested re-sync of book access.",
      });
    });

  const openReSync = () =>
    openModal(
      <ReSyncBookAccessModal
        canOverwriteSubpages={!!user.isSuperAdmin}
        onConfirm={(cascade) => {
          closeAllModals();
          reSyncAccess(cascade);
        }}
        onCancel={closeAllModals}
      />,
    );

  const team = useMemo((): TeamMember[] => {
    if (!project) return [];
    const withRole = (users: User[] | undefined, roleValue: string) =>
      (users ?? []).map((m) => ({ ...m, roleValue }));
    return sortUsersByName([
      ...withRole(project.leads, "lead"),
      ...withRole(project.liaisons, "liaison"),
      ...withRole(project.members, "member"),
      ...withRole(project.auditors, "auditor"),
    ]) as TeamMember[];
  }, [project]);

  const teamPages = Math.max(Math.ceil(team.length / PAGE_SIZE), 1);
  const activeTeamPage = Math.min(teamPage, teamPages);
  const visibleTeam = team.slice(
    (activeTeamPage - 1) * PAGE_SIZE,
    activeTeamPage * PAGE_SIZE,
  );

  if (isLoading || !project) {
    return (
      <div className={PAGE_CLASSES}>
        <div className={CONTAINER_CLASSES} aria-busy="true">
          <Skeleton className="h-9 w-72" />
          <Skeleton className="h-5 w-96" />
          <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
            <Skeleton className="h-40 max-lg:hidden" />
            <div className="flex max-w-4xl flex-col gap-6">
              <Skeleton className="h-64" />
              <Skeleton className="h-48" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={PAGE_CLASSES}>
      <div className={CONTAINER_CLASSES}>
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-2">
            <Heading level={1} className="m-0!">
              Manage Team
            </Heading>
            <Breadcrumb className="pl-0.5">
              <Breadcrumb.Item>
                <Link to="/projects">Projects</Link>
              </Breadcrumb.Item>
              <Breadcrumb.Item>
                <Link to={`/projects/${projectID}`}>{project.title}</Link>
              </Breadcrumb.Item>
              <Breadcrumb.Item isCurrent>Team</Breadcrumb.Item>
            </Breadcrumb>
          </div>
          {hasLibraryBook && (
            <Button
              variant="outline"
              icon={<IconRefresh size={16} />}
              onClick={openReSync}
              disabled={busy}
            >
              Re-Sync Book Access
            </Button>
          )}
        </header>

        <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
          <SectionNav
            sections={TEAM_SECTIONS}
            ariaLabel="Team sections"
          />
          <div className="flex min-w-0 max-w-4xl flex-col gap-6">
            <SectionCard
              id="team-members"
              title="Current Team Members"
              description={`${team.length} ${team.length === 1 ? "person" : "people"} on this project.`}
              aria-busy={busy}
            >
              {visibleTeam.length === 0 ? (
                <EmptyRow>No team members yet.</EmptyRow>
              ) : (
                <ul className={LIST_CLASSES}>
                  {visibleTeam.map((member) => {
                    const name = `${member.firstName} ${member.lastName}`;
                    const accessEntry = teamLibraryAccess?.find(
                      (entry) => entry.id === member.uuid,
                    );
                    const lacksAccess =
                      hasLibraryBook && accessEntry
                        ? !accessEntry.hasAccess
                        : false;
                    return (
                      <li key={member.uuid} className={ROW_CLASSES}>
                        <Avatar
                          src={member.avatar || undefined}
                          name={name}
                          size="sm"
                        />
                        <div className="flex min-w-0 flex-[1_1_12rem] flex-col items-start gap-1">
                          {accessEntry?.centralID &&
                          (user.isSuperAdmin || user.isSupport) ? (
                            <DavisLink
                              href={`/controlpanel/libreone/users/${accessEntry.centralID}`}
                              external
                              size="sm"
                            >
                              {name}
                            </DavisLink>
                          ) : (
                            <Text size="sm" truncate className="max-w-full">
                              {name}
                            </Text>
                          )}
                          {lacksAccess && (
                            <Badge
                              label="No library access"
                              variant="warning"
                              size="sm"
                            />
                          )}
                        </div>
                        <Select
                          name={`role-${member.uuid}`}
                          label={`Role for ${name}`}
                          labelClassName="sr-only"
                          placeholder="Change role..."
                          options={roleSelectOptions}
                          value={member.roleValue}
                          disabled={busy}
                          onChange={(e) =>
                            changeMemberRole(member.uuid, e.target.value)
                          }
                          className="w-40"
                        />
                        <Button
                          variant="destructive"
                          size="sm"
                          icon={<IconX size={14} />}
                          disabled={busy}
                          aria-label={`Remove ${name}`}
                          onClick={() => removeMember(member.uuid)}
                        >
                          Remove
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <Pagination
                page={activeTeamPage}
                totalPages={teamPages}
                onChange={setTeamPage}
                size="sm"
                className="justify-center border-t border-neutral-200 px-5 py-3 empty:hidden"
              />
            </SectionCard>

            <SectionCard
              id="team-invite"
              title="Invite Team Members By Email"
              description="Invitees join as members once they accept. Change their role here before or after they accept."
              aria-busy={busy || invitationsLoading}
            >
              <form
                onSubmit={sendInvite}
                className="flex flex-wrap items-end gap-3 px-5 py-4"
              >
                <Input
                  name="inviteEmail"
                  type="email"
                  label="Email address"
                  placeholder="name@example.edu"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="min-w-0 flex-[1_1_16rem]"
                />
                <Button
                  type="submit"
                  variant="primary"
                  icon={<IconSend size={15} />}
                  disabled={!inviteEmail || busy}
                >
                  Send Invite
                </Button>
              </form>
              <Heading
                as="h3"
                level={6}
                className="m-0! border-t border-neutral-200 px-5! pt-4! pb-2!"
              >
                Pending Invitations
              </Heading>
              {invitationsLoading ? (
                <EmptyRow>Loading invitations...</EmptyRow>
              ) : invitations.length === 0 ? (
                <EmptyRow>No pending invitations.</EmptyRow>
              ) : (
                <ul className={LIST_CLASSES}>
                  {invitations.map((inv) => (
                    <li key={inv.inviteID} className={ROW_CLASSES}>
                      <Text
                        size="sm"
                        truncate
                        className="min-w-0 flex-[1_1_12rem]"
                      >
                        {inv.email}
                      </Text>
                      <Select
                        name={`inv-role-${inv.inviteID}`}
                        label={`Role for ${inv.email}`}
                        labelClassName="sr-only"
                        placeholder="Change role..."
                        options={roleSelectOptions}
                        value={inv.role}
                        disabled={busy}
                        onChange={(e) =>
                          changeInvitationRole(inv.inviteID, e.target.value)
                        }
                        className="w-40"
                      />
                      <Button
                        variant="destructive"
                        size="sm"
                        icon={<IconTrash size={14} />}
                        disabled={busy}
                        aria-label={`Delete invitation for ${inv.email}`}
                        onClick={() => deleteInvitation(inv.inviteID)}
                      >
                        Delete
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Pagination
                page={invitationPage}
                totalPages={invitationPages}
                onChange={fetchInvitations}
                size="sm"
                className="justify-center border-t border-neutral-200 px-5 py-3 empty:hidden"
              />
            </SectionCard>

            <SectionCard
              id="team-add"
              title="Add Team Members By Name"
              description="Search by name or email address. Turn off the switch to only find users who share your email domain."
              aria-busy={busy || searchLoading}
            >
              <div className="flex flex-col gap-4 px-5 py-4">
                <Switch
                  name="includeOutsideOrg"
                  label={`Include users outside of ${userOrgDomain || "your organization"}`}
                  checked={includeOutsideOrg}
                  onChange={(checked) => {
                    setIncludeOutsideOrg(checked);
                    if (hasSearched) searchUsers(searchString, checked);
                  }}
                />
                <Input
                  name="teamSearch"
                  type="search"
                  label="Search users"
                  placeholder="Start typing a name or email..."
                  value={searchString}
                  onChange={(e) => {
                    setSearchString(e.target.value);
                    searchUsersDebounced(e.target.value, includeOutsideOrg);
                  }}
                />
              </div>
              <div aria-live="polite" className="border-t border-neutral-200">
                {searchLoading ? (
                  <EmptyRow>Searching...</EmptyRow>
                ) : !hasSearched ? (
                  <EmptyRow>
                    Start typing to search for users to add to the project.
                  </EmptyRow>
                ) : searchResults.length === 0 ? (
                  <EmptyRow>No users found. Try another search.</EmptyRow>
                ) : (
                  <ul className={LIST_CLASSES}>
                    {searchResults.map((item) => {
                      const name = `${item.firstName} ${item.lastName}`;
                      const orgs = item.orgs
                        ? truncateString(
                            item.orgs
                              .slice(0, 3)
                              .map((o: { name: string }) => o.name)
                              .join(", "),
                            135,
                          )
                        : "";
                      const details = [
                        orgs !== "Unknown Organization" && orgs,
                        item.emailDomain,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <li key={item.uuid} className={ROW_CLASSES}>
                          <Avatar
                            src={item.avatar || undefined}
                            name={name}
                            size="sm"
                          />
                          <div className="flex min-w-0 flex-[1_1_12rem] flex-col">
                            <Text size="sm" truncate>
                              {name}
                            </Text>
                            {details && (
                              <Text size="sm" color="muted" truncate>
                                {details}
                              </Text>
                            )}
                          </div>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<IconUserPlus size={14} />}
                            disabled={busy}
                            aria-label={`Add ${name} to project`}
                            onClick={() => addMember(item.uuid)}
                          >
                            Add to Project
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </SectionCard>

            <div>
              <Button
                variant="outline"
                as={Link}
                to={`/projects/${projectID}`}
                icon={<IconArrowLeft size={16} />}
              >
                Back to Project
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProjectTeam;
