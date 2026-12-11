import AuthHelper from "../util/AuthHelper";
import { useTypedSelector } from "../../state/hooks";
import useClientConfig from "../../hooks/useClientConfig";
import { getCommonsBaseURL } from "../../utils/misc";
import { Avatar, Menu, Stack, Text } from "@libretexts/davis-react";
import { IconLock, IconLogout, IconTicket, IconUser } from "@tabler/icons-react";

interface UserDropdownProps {
  showAvatar?: boolean;
  dropdown?: boolean;
  className?: string;
}

const UserDropdown: React.FC<UserDropdownProps> = ({
  showAvatar = true,
}) => {
  const user = useTypedSelector((state) => state.user);
  const { clientConfig } = useClientConfig();
  const centralIdentityBaseUrl = clientConfig?.central_identity_base_url || "";
  const mainCommonsUrl = getCommonsBaseURL(clientConfig);

  return (
    <Menu>
      <Menu.Button
        className="min-h-[36px]! max-h-[36px]! w-full! nav:w-auto! whitespace-nowrap"
        style={{
          height: "36px",
          minHeight: "36px",
          maxHeight: "36px",
          paddingLeft: "14px",
          paddingRight: "14px",
          fontSize: "14px",
          whiteSpace: "nowrap",
        }}
      >
        {showAvatar && <Avatar src={`${user.avatar}`} name={`${user.firstName} ${user.lastName}`} size="xs" />}
        <Text size="sm" className="text-white whitespace-nowrap" style={{ whiteSpace: "nowrap" }}>
          {user.firstName} {user.lastName}
        </Text>
      </Menu.Button>
      <Menu.Items className="z-[10000]!">
        <Menu.Label>Signed in as {user.email}</Menu.Label>
        <Menu.Item
          onClick={() => window.open(
            `${centralIdentityBaseUrl}/profile`,
            "_blank",
            "noopener noreferrer"
          )}
          children={(
            <Stack direction="horizontal" gap="sm" align="center">
              <IconUser />
              <Text>
                Profile
              </Text>
            </Stack>
          )}
        />
        <Menu.Item
          onClick={
            () => window.open(
              `${centralIdentityBaseUrl}/security`,
              "_blank",
              "noopener noreferrer"
            )
          }
          children={(
            <Stack direction="horizontal" gap="sm" align="center">
              <IconLock />
              <Text>
                Security
              </Text>
            </Stack>
          )}
        />
        <Menu.Item
          onClick={
            () => window.open(
              `${mainCommonsUrl}/support/dashboard`,
              "_blank",
              "noopener noreferrer"
            )
          }
          children={(
            <Stack direction="horizontal" gap="sm" align="center">
              <IconTicket />
              <Text>
                My Support Tickets
              </Text>
            </Stack>
          )}
        />
        <Menu.Item
          onClick={() => AuthHelper.logout()}
          children={(
            <Stack direction="horizontal" gap="sm" align="center">
              <IconLogout />
              <Text>
                Log out
              </Text>
            </Stack>
          )}
        />
      </Menu.Items>
    </Menu>
  );
};

export default UserDropdown;
