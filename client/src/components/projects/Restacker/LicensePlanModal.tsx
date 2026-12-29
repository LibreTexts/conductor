import { Button, Modal, Radio, RadioGroup, Stack, Text } from "@libretexts/davis-react";
import React, { useEffect, useState } from "react";
import { getLicenseText } from "../../util/LicenseOptions";
import LicenseBadge from "./LicenseBadge";
import { describeConflicts } from "./BulkLicenseModal";
import {
  LICENSE_OBJECTIVES,
  toTocLicense,
  type LicenseChangeReason,
  type LicenseChoice,
  type LicensePlan,
} from "./licenseOptimizer";
import { parseLicenseVersion } from "./util";

interface LicensePlanModalProps {
  open: boolean;
  plans: LicensePlan[];
  loading?: boolean;
  onCancel: () => void;
  onApply: (plan: LicensePlan) => void;
}

/**
 * Pages are indented by their level in the table of contents, as in the Restacker table.
 * The base matches the cells' px-3 padding, so top-level pages line up with the other columns.
 */
const BASE_INDENT = 12;
const INDENT_PER_LEVEL = 16;
const pageIndent = (depth = 0) => BASE_INDENT + depth * INDENT_PER_LEVEL;

const REASON_TEXT: Record<LicenseChangeReason | "book", string> = {
  structural: "Core page must be Public Domain",
  source: "Must match the page's source license",
  compatible: "Compatible with the book and the page's content",
  book: "Book license",
};

function choiceText(choice: LicenseChoice): string {
  return getLicenseText(
    choice.license,
    choice.version ? (parseLicenseVersion(choice.version) ?? choice.version) : "",
  );
}

function planLabel(plan: LicensePlan): string {
  return plan.objectives
    .map((id) => LICENSE_OBJECTIVES.find((o) => o.id === id)?.label ?? id)
    .join(" · ");
}

function planSummary(plan: LicensePlan): string {
  const parts = [
    plan.book.changed
      ? `Book license changes to ${choiceText(plan.book.to)}`
      : "Book license stays the same",
    `${plan.changes.length} page license${plan.changes.length === 1 ? "" : "s"} change${
      plan.changes.length === 1 ? "s" : ""
    }`,
  ];
  if (plan.unresolvable.length > 0) {
    parts.push(
      `${plan.unresolvable.length} page${
        plan.unresolvable.length === 1 ? " needs" : "s need"
      } manual review`,
    );
  }
  // A plan that several objectives agree on gets one card; its label names them all.
  const description =
    plan.objectives.length === 1
      ? LICENSE_OBJECTIVES.find((o) => o.id === plan.objectives[0])?.description
      : "This is the best plan under each of the goals named above.";
  return `${parts.join("; ")}. ${description ?? ""}`.trim();
}

const cellClass = "border-b border-gray-100 px-3 py-2";
const headClass = "border-b border-gray-200 px-3 py-2 font-medium text-gray-700";

/**
 * "Suggest fixes": shows the license plan the optimizer found for each objective,
 * lets the user pick one, and previews its changes before applying them.
 */
const LicensePlanModal: React.FC<LicensePlanModalProps> = ({
  open,
  plans,
  loading,
  onCancel,
  onApply,
}) => {
  const [selected, setSelected] = useState("0");
  useEffect(() => {
    if (open) setSelected("0");
  }, [open, plans]);

  const plan = plans[Number(selected)] ?? plans[0];
  const hasChanges = !!plan && (plan.book.changed || plan.changes.length > 0);
  const nothingToDo = plans.every((p) => !p.book.changed && p.changes.length === 0);

  return (
    <Modal open={open} onClose={onCancel} size="xl">
      <Modal.Header>
        <Modal.Title>Suggested License Fixes</Modal.Title>
        <Modal.Close aria-label="Close suggested license fixes" />
      </Modal.Header>
      <Modal.Body>
        {!plan ? null : nothingToDo ? (
          <Text size="sm">
            {plan.unresolvable.length > 0
              ? "No license change can resolve the remaining conflicts. The pages below need manual review."
              : "Every page is already compliant. No changes are needed."}
          </Text>
        ) : (
          <Stack direction="vertical" gap="md">
            <Text size="sm" className="text-neutral-700">
              Each plan resolves as many conflicts as possible, measured a different way. Choose
              one to preview its changes. Only make a license more permissive if you hold the
              rights to relicense that content.
            </Text>
            <RadioGroup
              name="license-plan"
              label="Choose a plan"
              value={selected}
              onChange={setSelected}
            >
              {plans.map((p, i) => (
                <Radio
                  key={p.objectives.join("-")}
                  value={String(i)}
                  label={planLabel(p)}
                  description={planSummary(p)}
                />
              ))}
            </RadioGroup>
            {hasChanges && (
              <div className="max-h-[40vh] overflow-y-auto rounded border border-gray-200">
                <table className="w-full border-collapse text-sm">
                  <caption className="sr-only">
                    {`License changes in the ${planLabel(plan)} plan`}
                  </caption>
                  <thead className="sticky top-0 bg-gray-50 text-left">
                    <tr>
                      <th scope="col" className={headClass}>Page</th>
                      <th scope="col" className={headClass}>Current</th>
                      <th scope="col" className={headClass}>Proposed</th>
                      <th scope="col" className={headClass}>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.book.changed && (
                      <tr className="bg-white">
                        <th scope="row" className={`${cellClass} text-left font-semibold`}>
                          Book
                        </th>
                        <td className={`${cellClass} whitespace-nowrap`}>
                          <LicenseBadge license={plan.book.from} emptyLabel="None" />
                        </td>
                        <td className={`${cellClass} whitespace-nowrap`}>
                          <LicenseBadge license={toTocLicense(plan.book.to)} />
                        </td>
                        <td className={`${cellClass} text-gray-700`}>
                          Applied after the pages
                        </td>
                      </tr>
                    )}
                    {plan.changes.map((change, i) => (
                      <tr
                        key={change.id}
                        className={(i + (plan.book.changed ? 1 : 0)) % 2 === 0 ? "bg-white" : "bg-gray-50"}
                      >
                        <th
                          scope="row"
                          className={`${cellClass} break-words max-w-[260px] text-left font-normal`}
                          style={{ paddingLeft: pageIndent(change.depth) }}
                        >
                          {change.title}
                        </th>
                        <td className={`${cellClass} whitespace-nowrap`}>
                          <LicenseBadge license={change.from} emptyLabel="None" />
                        </td>
                        <td className={`${cellClass} whitespace-nowrap`}>
                          <LicenseBadge license={toTocLicense(change.to)} />
                        </td>
                        <td className={`${cellClass} text-gray-700`}>
                          {REASON_TEXT[change.reason]}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Stack>
        )}
        {plan && plan.unresolvable.length > 0 && (
          <Stack direction="vertical" gap="xs" className="mt-4">
            <Text size="sm" className="font-semibold">
              {`Needs manual review (${plan.unresolvable.length})`}
            </Text>
            <Text size="sm" className="text-neutral-700">
              These pages still conflict under this plan. Where a page's Source or Content
              licenses can't be combined, that content needs replacing or removing. A Source license
              that is retired, unknown or missing its version must be corrected first. A page with
              neither keeps its license, which is yours to review.
            </Text>
            <ul className="max-h-[20vh] list-disc overflow-y-auto pl-6 text-sm">
              {plan.unresolvable.map((u) => (
                <li key={u.id} style={{ marginLeft: pageIndent(u.depth) - BASE_INDENT }}>
                  {u.title}
                  {u.reason === "no-source" && (
                    <span className="text-neutral-700">
                      {u.missingVersion
                        ? " (no Source or Content license; missing its version)"
                        : " (no Source or Content license)"}
                    </span>
                  )}
                  {u.conflicts.length > 0 && (
                    <span className="text-red-800">
                      {` (incompatible with ${describeConflicts(u.conflicts)})`}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Stack>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button
          variant="outline"
          onClick={onCancel}
          disabled={loading}
          aria-label="Cancel suggested license fixes"
        >
          Cancel
        </Button>
        {!nothingToDo && plan && (
          <Button
            variant="primary"
            onClick={() => onApply(plan)}
            loading={loading}
            disabled={!hasChanges}
          >
            {`Apply ${planLabel(plan)} Plan`}
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

export default LicensePlanModal;
