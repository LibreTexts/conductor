import { useMemo, useState, useEffect } from "react";
import axios from "axios";
import {
  Modal,
  Form,
  Button,
  Icon,
  ModalProps,
  Loader,
  Image,
  Dropdown,
  Popup,
  Table,
  Input,
  TableProps,
  Radio,
  Pagination,
  Dimmer,
} from "semantic-ui-react";
import {
  AddableProjectTeamMember,
  Project,
  TeamMemberLibraryAccess,
  User,
} from "../../types";
import {
  isEmptyString,
  sortUsersByName,
  truncateString,
} from "../util/HelperFunctions";
import { projectRoleOptions } from "../util/ProjectHelpers";
import useGlobalError from "../error/ErrorHooks";
import useDebounce from "../../hooks/useDebounce";
import { useTypedSelector } from "../../state/hooks";
import { extractEmailDomain } from "../../utils/misc";
import api from "../../api";
import ReSyncBookAccessModal, { ReSyncCascade } from "./ReSyncBookAccessModal";
import { useNotifications } from "../../context/NotificationContext";
import { Link } from "@libretexts/davis-react";
import useProjectTeamLibraryAccess from "../../hooks/useProjectTeamLibraryAccess";

type ProjectDisplayMember = User & { roleValue: string; roleDisplay: string };

interface ProjectInvitation {
  inviteID: string;
  email: string;
  role: string;
  projectID: string;
  // token: string;
}

interface ManageTeamModalProps extends ModalProps {
  show: boolean;
  project: Project;
  onDataChanged: () => void;
  onClose: () => void;
}

interface RenderInvitationTableProps extends TableProps {
  invitations: ProjectInvitation[];
  loading: boolean;
  onDeleteInvitation: (id: string) => void;
  onChangeRole: (inviteID: string, role: string) => void;
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

const ITEMS_PER_TEAM_PAGE = 5;

interface CurrentTeamTableProps extends TableProps {
  project: Project;
  teamLibraryAccess: TeamMemberLibraryAccess[] | null | undefined;
  canViewCentralID: boolean;
  roleChangeLoading: boolean;
  onChangeRole: (memberUUID: string, newRole: string) => void;
  onRemoveMember: (memberUUID: string) => void;
}

/**
 * Declared at module scope on purpose: defining it inside ManageTeamModal gives
 * it a new component identity on every render, which remounts the table and
 * resets its pagination on unrelated parent state changes.
 */
const CurrentTeamTable: React.FC<CurrentTeamTableProps> = ({
  project,
  teamLibraryAccess,
  canViewCentralID,
  roleChangeLoading,
  onChangeRole,
  onRemoveMember,
  ...rest
}) => {
  const [currentTeamPage, setCurrentTeamPage] = useState(1);

  const projTeam: ProjectDisplayMember[] = [];
  if (project.leads && Array.isArray(project.leads)) {
    project.leads.forEach((item) => {
      projTeam.push({ ...item, roleValue: "lead", roleDisplay: "Lead" });
    });
  }
  if (project.liaisons && Array.isArray(project.liaisons)) {
    project.liaisons.forEach((item) => {
      projTeam.push({ ...item, roleValue: "liaison", roleDisplay: "Liaison" });
    });
  }
  if (project.members && Array.isArray(project.members)) {
    project.members.forEach((item) => {
      projTeam.push({ ...item, roleValue: "member", roleDisplay: "Member" });
    });
  }
  if (project.auditors && Array.isArray(project.auditors)) {
    project.auditors.forEach((item) => {
      projTeam.push({ ...item, roleValue: "auditor", roleDisplay: "Auditor" });
    });
  }
  const sortedTeam = sortUsersByName(projTeam) as ProjectDisplayMember[];

  const totalTeamPages = Math.ceil(sortedTeam.length / ITEMS_PER_TEAM_PAGE);
  // Removing members can shrink the team below the active page
  const activeTeamPage = Math.min(currentTeamPage, Math.max(totalTeamPages, 1));
  const startIndex = (activeTeamPage - 1) * ITEMS_PER_TEAM_PAGE;
  const paginatedTeam = sortedTeam.slice(
    startIndex,
    startIndex + ITEMS_PER_TEAM_PAGE
  );

  return (
    <>
      <Table celled striped compact {...rest}>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell width={"7"}>Name</Table.HeaderCell>
            <Table.HeaderCell width={"2"}>Role</Table.HeaderCell>
            <Table.HeaderCell width={"1"}>Actions</Table.HeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {paginatedTeam.map((item) => {
            const teamData = teamLibraryAccess || [];
            const accessEntry = teamData.find((entry) => entry.id === item.uuid);

            const lacksAccess = accessEntry ? !accessEntry.hasAccess : false;

            return (
              <Table.Row key={item.uuid}>
                <Table.Cell>
                  {lacksAccess &&
                    project.libreLibrary &&
                    project.libreCoverID && (
                      <Popup
                        content="This user doesn't have access to the library for this project. If this is not expected, they should complete instructor verification or contact our Support Center."
                        trigger={
                          <Icon
                            name="warning sign"
                            color="yellow"
                            className="!mr-2"
                          />
                        }
                      />
                    )}
                  <Image avatar src={item.avatar} />
                  {/* Link to the user's central identity page if they have a central ID and the current user is a super admin or support */}
                  {accessEntry && accessEntry.centralID && canViewCentralID ? (
                    <Link
                      href={`/controlpanel/libreone/users/${accessEntry.centralID}`}
                      external
                      target="_blank"
                    >
                      {item.firstName} {item.lastName}
                    </Link>
                  ) : (
                    <span>
                      {item.firstName} {item.lastName}
                    </span>
                  )}
                </Table.Cell>
                <Table.Cell>
                  <Dropdown
                    placeholder="Change role..."
                    selection
                    options={projectRoleOptions}
                    value={item.roleValue}
                    loading={roleChangeLoading}
                    onChange={(_e, { value }) => {
                      onChangeRole(item.uuid, value ? value.toString() : "");
                    }}
                  />
                </Table.Cell>
                <Table.Cell>
                  <Button
                    color="red"
                    className="ml-1p"
                    onClick={() => {
                      onRemoveMember(item.uuid);
                    }}
                    icon
                  >
                    <Icon name="remove circle" />
                    <span className="ml-2">Remove</span>
                  </Button>
                </Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table>
      {totalTeamPages > 1 && (
        <div className="flex justify-center mt-4">
          <Pagination
            activePage={activeTeamPage}
            totalPages={totalTeamPages}
            onPageChange={(_e, { activePage }) => {
              setCurrentTeamPage(Number(activePage));
            }}
            firstItem={totalTeamPages > 2 ? undefined : null}
            lastItem={totalTeamPages > 2 ? undefined : null}
          />
        </div>
      )}
    </>
  );
};

const InvitationTable: React.FC<RenderInvitationTableProps> = ({
  invitations,
  loading,
  onDeleteInvitation,
  onChangeRole,
  currentPage,
  totalPages,
  onPageChange,
  ...rest
}) => {
  return (
    <>
      <Table celled striped compact {...rest}>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell width={"7"}>Email Address</Table.HeaderCell>
            <Table.HeaderCell width={"2"}>Role</Table.HeaderCell>
            <Table.HeaderCell width={"1"}>Actions</Table.HeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {loading ? (
            <Table.Row>
              <Table.Cell colSpan={3}>
                <Loader active inline="centered" />
              </Table.Cell>
            </Table.Row>
          ) : invitations.length === 0 ? (
            <Table.Row>
              <Table.Cell colSpan={3} textAlign="center">
                No pending invitations
              </Table.Cell>
            </Table.Row>
          ) : (
            invitations.map((invitation) => (
              <Table.Row key={invitation.inviteID}>
                <Table.Cell>{invitation.email}</Table.Cell>
                <Table.Cell>
                  <Dropdown
                    placeholder="Change role..."
                    selection
                    options={projectRoleOptions}
                    value={invitation.role}
                    onChange={(_e, { value }) => {
                      onChangeRole(
                        invitation.inviteID,
                        value ? value.toString() : ""
                      );
                    }}
                  />
                </Table.Cell>
                <Table.Cell>
                  <Button
                    color="red"
                    icon
                    onClick={() => onDeleteInvitation(invitation.inviteID)}
                  >
                    <Icon name="remove circle" />
                    <span className="ml-2">Delete</span>
                  </Button>
                </Table.Cell>
              </Table.Row>
            ))
          )}
        </Table.Body>
      </Table>
      {totalPages > 1 && (
        <div className="flex justify-center mt-4">
          <Pagination
            activePage={currentPage}
            totalPages={totalPages}
            onPageChange={(_e, { activePage }) =>
              onPageChange(Number(activePage))
            }
            firstItem={totalPages > 2 ? undefined : null}
            lastItem={totalPages > 2 ? undefined : null}
          />
        </div>
      )}
    </>
  );
};

const ManageTeamModal: React.FC<ManageTeamModalProps> = ({
  show,
  project,
  onDataChanged,
  onClose,
}) => {
  const { handleGlobalError } = useGlobalError();
  const { debounce } = useDebounce();
  const user = useTypedSelector((state) => state.user);
  const { addNotification } = useNotifications();
  const [loading, setLoading] = useState<boolean>(false);
  const [showReSyncModal, setShowReSyncModal] = useState<boolean>(false);
  const [hasNotSearched, setHasNotSearched] = useState<boolean>(true);
  const [searchString, setSearchString] = useState<string>("");
  const [inviteEmail, setInviteEmail] = useState<string>("");
  const [includeOutsideOrg, setIncludeOutsideOrg] = useState<boolean>(true);
  const [invitationsLoading, setInvitationsLoading] = useState<boolean>(false);
  const [pendingInvitations, setPendingInvitations] = useState<
    ProjectInvitation[]
  >([]);
  const [teamUserOptions, setTeamUserOptions] = useState<
    AddableProjectTeamMember[]
  >([]);
  const [teamUserOptsLoading, setTeamUserOptsLoading] =
    useState<boolean>(false);
  const [currentInvitationPage, setCurrentInvitationPage] = useState<number>(1);
  const [totalInvitationPages, setTotalInvitationPages] = useState<number>(1);

  const ITEMS_PER_INVITATION_PAGE = 5;

  const userOrgDomain = useMemo(() => {
    if (!user?.email) return "";
    return extractEmailDomain(user.email);
  }, [user.email]);

  const { access: teamLibraryAccess, invalidate } = useProjectTeamLibraryAccess(project.projectID, project.libreLibrary);

  /**
   * Resets state before calling the provided onClose function.
   */
  const handleClose = () => {
    setLoading(false);
    setTeamUserOptions([]);
    setTeamUserOptsLoading(false);
    setSearchString("");
    setHasNotSearched(true);
    setInviteEmail("");
    setCurrentInvitationPage(1);

    if (onClose) {
      onClose();
    }
  };

  const handleInviteSubmit = async () => {
    try {
      if (!project.projectID || !inviteEmail) {
        throw new Error("Please enter a valid email address");
      }

      setLoading(true);
      const res = await api.createProjectInvitation(
        project.projectID,
        inviteEmail,
        "member"
      );

      setInviteEmail("");
      setCurrentInvitationPage(1);
      await fetchPendingInvitations();
      onDataChanged();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  const fetchPendingInvitations = async (page: number = 1) => {
    try {
      setInvitationsLoading(true);

      const res = await api.getAllProjectInvitations(
        project.projectID,
        page,
        ITEMS_PER_INVITATION_PAGE
      );

      setPendingInvitations(res.data.invitations || []);
      setTotalInvitationPages(
        Math.ceil(res.data.total / ITEMS_PER_INVITATION_PAGE)
      );
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setInvitationsLoading(false);
    }
  };

  const handleDeleteInvitation = async (invitationId: string) => {
    try {
      setLoading(true);
      const res = await api.deleteInvitation(invitationId);
      await fetchPendingInvitations();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const fetchData = async () => {
      if (show) {
        // Only fetch if modal is shown
        setCurrentInvitationPage(1);
        await fetchPendingInvitations();
      }
    };

    fetchData();
  }, [show]);

  /**
   * Retrieves a list of users that can be added as team members to the
   * project, then processes and sets them in state.
   */
  async function getTeamUserOptions(
    searchString: string,
    includeOutsideOrg: boolean = false
  ) {
    try {
      if (!project.projectID) return;

      setHasNotSearched(false);
      setTeamUserOptsLoading(true);
      const res = await api.getAddableTeamMembers({
        projectID: project.projectID,
        searchString,
        includeOutsideOrg: includeOutsideOrg,
      });
      if (res.data.err) {
        throw new Error(res.data.errMsg);
      }

      if (!res.data.users || !Array.isArray(res.data.users)) {
        throw new Error(
          "Invalid response from server. This may be caused by an internal error."
        );
      }
      setTeamUserOptions(res.data.users);
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setTeamUserOptsLoading(false);
    }
  }

  const getTeamUserOptionsDebounced = debounce(
    (inputVal: string) => getTeamUserOptions(inputVal, includeOutsideOrg),
    200
  );

  /**
   * Submits a PUT request to the server to update the team member's
   * role in the project, then refreshes the project data.
   * @param {String} memberUUID - the UUID of the team member to update
   * @param {String} newRole - the new role setting
   */
  const submitChangeTeamMemberRole = async (
    memberUUID: string,
    newRole: string
  ) => {
    try {
      if (
        isEmptyString(memberUUID) ||
        isEmptyString(newRole) ||
        isEmptyString(project.projectID)
      ) {
        throw new Error(
          "Invalid user UUID or role. This may be caused by an internal error."
        );
      }

      setLoading(true);
      const res = await axios.put(
        `/project/${project.projectID}/team/${memberUUID}/role`,
        {
          newRole: newRole,
        }
      );
      if (res.data.err) {
        handleGlobalError(res.data.errMsg);
        return;
      }

      setTeamUserOptions([]);
      onDataChanged();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitChangeInvitationRole = async (inviteID: string, role: string) => {
    try {
      if (isEmptyString(inviteID) || isEmptyString(role)) {
        throw new Error(
          "Invalid invite ID or role. This may be caused by an internal error."
        );
      }
      setLoading(true);
      const res = await api.updateInvitationRole(inviteID, role);

      await fetchPendingInvitations(currentInvitationPage);
      onDataChanged();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  /**
   * Submits a PUT request to the server to remove the specified user
   * from the project's team, then refreshes the
   * project data and Addable Users options.
   * @param  {String} memberUUID  - the uuid of the user to remove
   */
  const submitRemoveTeamMember = async (memberUUID: string) => {
    try {
      if (isEmptyString(memberUUID) || isEmptyString(project.projectID)) {
        throw new Error(
          "Invalid user or project UUID. This may be caused by an internal error."
        );
      }

      setLoading(true);
      const res = await axios.delete(
        `/project/${project.projectID}/team/${memberUUID}`
      );
      if (res.data.err) {
        handleGlobalError(res.data.errMsg);
        return;
      }

      setTeamUserOptions([]);
      // Access results are keyed by team membership, so a removal makes them stale
      invalidate();
      onDataChanged();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  /**
   * Submits a PUT request to the server to add the user
   * in state (teamUserToAdd) to the project's team, then
   * refreshes the project data and Addable Users options.
   */
  const submitAddTeamMember = async (uuid: string) => {
    try {
      if (!project.projectID || !uuid) {
        throw new Error(
          "Invalid user or project UUID. This may be caused by an internal error."
        );
      }

      setLoading(true);
      const res = await axios.post(`/project/${project.projectID}/team`, {
        uuid,
      });

      if (res.data.err) {
        handleGlobalError(res.data.errMsg);
        return;
      }

      getTeamUserOptions(searchString); // Refresh addable users list
      // The new member has no entry in the cached access results yet, and a
      // missing entry renders as "has access"
      invalidate();
      onDataChanged();
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitReSyncAccess = async (cascade: ReSyncCascade) => {
    try {
      if (
        !project.libreCoverID ||
        !project.libreLibrary
      )
        return;

      setLoading(true);

      const res = await api.reSyncProjectTeamBookAccess(
        project.projectID,
        cascade
      );
      if (res.data.err) {
        handleGlobalError(res.data.errMsg);
        return;
      }

      invalidate();

      addNotification({
        type: "success",
        message: "Succesfully requested re-sync of book access.",
      });
    } catch (err) {
      handleGlobalError(err);
    } finally {
      setLoading(false);
    }
  };

  const onReSyncAccessClick = async () => {
    if (
      !project.libreCoverID ||
      !project.libreLibrary
    ) {
      return;
    }
    setShowReSyncModal(true);
  };

  // TEMP: ReSyncBookAccessModal is a Davis (Headless UI) dialog stacked on this
  // Semantic modal. It renders inline rather than through useModals so this
  // modal can stop treating clicks and Escape inside it as "outside" closes.
  // Remove once this modal migrates to Davis.
  return (
    <>
    {showReSyncModal && (
      <ReSyncBookAccessModal
        className="above-semantic-modal"
        canOverwriteSubpages={!!user.isSuperAdmin}
        onConfirm={(cascade) => {
          setShowReSyncModal(false);
          submitReSyncAccess(cascade);
        }}
        onCancel={() => setShowReSyncModal(false)}
      />
    )}
    <Modal
      data-testid="project-team-dialog"
      open={show}
      onClose={handleClose}
      size="large"
      closeIcon
      closeOnDimmerClick={!showReSyncModal}
      closeOnEscape={!showReSyncModal}
    >
      <Modal.Header className="!flex !flex-row !justify-between !items-center !w-full">
        <h2>Manage Project Team</h2>
        {project.libreLibrary &&
          project.libreCoverID && (
            <Button size="small" onClick={onReSyncAccessClick}>
              <Icon name="refresh" />
              Re-Sync Book Access
            </Button>
          )}
      </Modal.Header>
      <Modal.Content scrolling className="!min-h-[48rem] !relative">
        <Dimmer active={loading} inverted>
          <Loader active inline="centered" />
        </Dimmer>
        <p className="text-xl font-semibold">Current Team Members</p>
        <CurrentTeamTable
          project={project}
          teamLibraryAccess={teamLibraryAccess}
          canViewCentralID={!!user.isSuperAdmin || !!user.isSupport}
          roleChangeLoading={loading}
          onChangeRole={submitChangeTeamMemberRole}
          onRemoveMember={submitRemoveTeamMember}
          id="current-team-table"
          className="!mt-0.5"
        />

        <div className="mt-16">
          <p className="text-xl font-semibold mb-4">
            Invite Team Members By Email
          </p>
          <div className="flex flex-row gap-2 mb-4">
            <Input
              placeholder="Enter email address..."
              value={inviteEmail}
              onChange={(e, { value }) => setInviteEmail(value)}
              className="flex-grow"
            />
            <Button
              color="green"
              onClick={handleInviteSubmit}
              disabled={!inviteEmail}
            >
              <Icon name="send" />
              Send Invite
            </Button>
          </div>

          <div className="mt-8">
            <p className="text-lg font-semibold mb-2">
              Pending Invitations
            </p>
            <InvitationTable
              invitations={pendingInvitations}
              loading={invitationsLoading}
              onDeleteInvitation={handleDeleteInvitation}
              onChangeRole={submitChangeInvitationRole}
              currentPage={currentInvitationPage}
              totalPages={totalInvitationPages}
              onPageChange={(page) => {
                setCurrentInvitationPage(page);
                fetchPendingInvitations(page);
              }}
              className="!mt-0.5"
            />
          </div>
        </div>

        <Form onSubmit={(e) => e.preventDefault()} className="mt-16 h-72">
          <Form.Field className="flex flex-col">
            <div className="flex flex-row justify-between items-center mb-1">
              <div className="flex flex-row items-center">
                <p className="text-xl font-semibold">
                  Add Team Members By Name
                </p>
                <Popup
                  content="Add users to the project team by searching for their name or email address. You can use the toggle switch to the right to restrict the search to users with the same email address domain as you."
                  trigger={
                    <Icon
                      name="question circle outline"
                      className=" !ml-1"
                    />
                  }
                />
              </div>
              <div className="flex flex-row items-center">
                <label className="" htmlFor="outside-org-radio">
                  Include users outside of{" "}
                  <span className="">{userOrgDomain}</span>
                </label>
                <Radio
                  id="outside-org-radio"
                  toggle
                  className="ml-2"
                  checked={includeOutsideOrg}
                  onClick={(e) => {
                    const newChecked = !includeOutsideOrg;
                    setIncludeOutsideOrg(newChecked);
                    getTeamUserOptions(searchString, newChecked); // Refresh addable users list
                  }}
                />
              </div>
            </div>
            <Input
              icon="search"
              placeholder="Start typing to search by name or email..."
              value={searchString}
              onChange={(e, { value }) => {
                setSearchString(value);
                getTeamUserOptionsDebounced(value);
              }}
            />
          </Form.Field>
          <Table celled compact className="!mb-12">
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell width={"4"}>Name</Table.HeaderCell>
                <Table.HeaderCell width={"4"}>
                  Organization
                </Table.HeaderCell>
                <Table.HeaderCell width={"3"}>Domain</Table.HeaderCell>
                <Table.HeaderCell width={"2"}>Actions</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {teamUserOptsLoading && (
                <Table.Row>
                  <Table.Cell colSpan={4}>
                    <Loader active inline="centered" />
                  </Table.Cell>
                </Table.Row>
              )}
              {!teamUserOptsLoading &&
                teamUserOptions.map((item) => {
                  const orgsStr = item.orgs
                    ? truncateString(
                      item.orgs
                        .slice(0, 3)
                        .map((org: { name: string }) => org.name)
                        .join(", "),
                      135
                    )
                    : "";
                  return (
                    <Table.Row key={item.uuid}>
                      <Table.Cell>
                        <Image avatar src={item.avatar} />
                        {item.firstName} {item.lastName}
                      </Table.Cell>
                      <Table.Cell>
                        {orgsStr && orgsStr !== "Unknown Organization" && (
                          <p>{orgsStr}</p>
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        {item.emailDomain && <p>{item.emailDomain}</p>}
                      </Table.Cell>
                      <Table.Cell>
                        <Button
                          color="green"
                          className="ml-1p"
                          onClick={() => {
                            submitAddTeamMember(item.uuid);
                          }}
                          icon
                        >
                          <Icon name="add user" />
                          <span className="ml-2">Add to Project</span>
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              {!teamUserOptsLoading &&
                !hasNotSearched &&
                teamUserOptions.length === 0 && (
                  <Table.Row>
                    <Table.Cell colSpan={4}>
                      <p className="text-center">
                        No users found. Please try another search.
                      </p>
                    </Table.Cell>
                  </Table.Row>
                )}
              {!teamUserOptsLoading && hasNotSearched && (
                <Table.Row>
                  <Table.Cell colSpan={4}>
                    <p className="text-center">
                      Start typing to search for users to add to the
                      project.
                    </p>
                  </Table.Cell>
                </Table.Row>
              )}
            </Table.Body>
          </Table>
        </Form>
      </Modal.Content>
      <Modal.Actions>
        <Button data-testid="project-team-close" onClick={handleClose}>Close</Button>
      </Modal.Actions>
    </Modal>
    </>
  );
};

export default ManageTeamModal;
