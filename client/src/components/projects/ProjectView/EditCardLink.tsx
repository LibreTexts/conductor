import { Link } from "react-router-dom";
import { iconButton } from "@libretexts/davis-core";
import { IconPencil } from "@tabler/icons-react";

/** Icon-only edit link for a card header. Davis's IconButton can't render as a link. */
const EditCardLink = ({ to, label }: { to: string; label: string }) => (
  <Link to={to} aria-label={label} className={iconButton({ variant: "ghost", size: "sm" })}>
    <IconPencil size={16} aria-hidden="true" />
  </Link>
);

export default EditCardLink;
