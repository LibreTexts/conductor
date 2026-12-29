import { Alert } from "@libretexts/davis-react";
import useUXAcknowledgment from "../../hooks/useUXAcknowledgment";
import { UX_ACKNOWLEDGMENT_KEYS } from "../../utils/uxAcknowledgmentKeys";

// Hard cutoff so the "coming soon" notice can't outlive the redesign launch.
const NOTICE_EXPIRES = new Date("2027-01-08T00:00:00Z");

const ProjectsRedesignBanner: React.FC = () => {
  const { shouldShow, acknowledge } = useUXAcknowledgment(
    UX_ACKNOWLEDGMENT_KEYS.PROJECTS_REDESIGN_COMING
  );

  if (!shouldShow || new Date() > NOTICE_EXPIRES) return null;

  return (
    <Alert
      variant="info"
      message="Projects is getting a new look soon. Your tools and features will stay the same. We're reorganizing them to make them easier to find."
      dismissible
      onDismiss={() => acknowledge("dismissed")}
      className="mb-4"
    />
  );
};

export default ProjectsRedesignBanner;
