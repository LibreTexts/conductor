import { Button } from "@libretexts/davis-react";
import { IconSwitchHorizontal } from "@tabler/icons-react";
import { User } from "../../types";

interface SwitchAppProps {
    parent: "commons" | "conductor" | "support";
    user: User | null;
}

const SwitchApp: React.FC<SwitchAppProps> = ({ parent, user }) => {

    const getSwitchToApp = (): { label: string; href: string } => {
        if (parent === "conductor") {
            return { label: "Commons", href: "/" };
        } else if (parent === "support") {
            if (user && user.isAuthenticated) {
                return { label: "Conductor", href: "/home" };
            }
        } else if (parent === "commons") {
            if (user && user.isAuthenticated) {
                return { label: "Conductor", href: "/home" };
            }
        }

        // Default case (from Commons or if support user not authenticated) is to switch to Commons
        return { label: "Commons", href: "/" };
    }

    const switchToApp = getSwitchToApp();

    if (parent === "commons" && !user?.isAuthenticated) {
        // Don't show switch app button in Commons if user not authenticated, since the only destination is Conductor which also requires authentication
        return null;
    }

    return (
        <div className="flex items-center">
            <Button
                size="sm"
                onClick={() => {
                    window.location.href = switchToApp.href;
                }}
                aria-label={`Back to ${switchToApp.label}`}
                className="min-h-[36px]! max-h-[36px]! px-3.5! py-1.5! text-sm! whitespace-nowrap"
                style={{
                    height: "36px",
                    minHeight: "36px",
                    maxHeight: "36px",
                    paddingLeft: "14px",
                    paddingRight: "14px",
                    paddingTop: "6px",
                    paddingBottom: "6px",
                    fontSize: "14px",
                    lineHeight: "20px",
                    whiteSpace: "nowrap",
                }}
                icon={<IconSwitchHorizontal size={16} />}
                iconPosition="left"
            >
                {switchToApp.label}
            </Button>
        </div>
    );
}

export default SwitchApp;