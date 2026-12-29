import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createColumnHelper } from "@libretexts/davis-react-table";
import LicenseTable, { ROW_HEADER_COLUMN_ID } from "./LicenseTable";
import LicenseEditor from "./LicenseEditor";
import LicensePlanModal from "./LicensePlanModal";
import { proposeLicensePlans } from "./licenseOptimizer";

type Row = { id: string; title: string; status: string };

const columnHelper = createColumnHelper<Row>();
const columns = [
  columnHelper.accessor("title", {
    id: ROW_HEADER_COLUMN_ID,
    header: "Page Title",
    cell: ({ getValue }) => getValue(),
  }),
  columnHelper.accessor("status", {
    header: "Status",
    cell: ({ getValue }) => getValue(),
  }),
];

describe("LicenseTable", () => {
  it("exposes the page title column as row headers", () => {
    render(
      <LicenseTable<Row>
        data={[
          { id: "1", title: "Front Matter", status: "ok" },
          { id: "2", title: "Chapter 1", status: "conflict" },
        ]}
        columns={columns}
        caption="License compliance by page"
      />,
    );

    const table = screen.getByRole("table", {
      name: "License compliance by page",
    });
    const rowHeaders = within(table).getAllByRole("rowheader");
    expect(rowHeaders.map((cell) => cell.textContent)).toEqual([
      "Front Matter",
      "Chapter 1",
    ]);
    // Other columns stay ordinary cells.
    expect(within(table).getByRole("cell", { name: "conflict" })).toBeTruthy();
  });
});

describe("LicenseEditor", () => {
  it("names the edit button with its visible text and the page", () => {
    render(
      <LicenseEditor
        field="page"
        pageTitle="Chapter 1"
        editable
        onSubmit={() => {}}
      />,
    );

    // Visible "Not set" comes first (label in name), then the context.
    expect(
      screen.getByRole("button", {
        name: "Not set, edit page license for Chapter 1",
      }),
    ).toBeTruthy();
  });

  it("names Save and Cancel with the page while editing", () => {
    render(
      <LicenseEditor
        field="book"
        pageTitle="Chapter 1"
        editable
        isEditing
        onSubmit={() => {}}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Save book license for Chapter 1" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Cancel editing book license for Chapter 1",
      }),
    ).toBeTruthy();
    // Selects are named by their visible labels, not an aria-label override.
    expect(screen.getByRole("combobox", { name: "License" })).toBeTruthy();
  });
});

describe("LicensePlanModal", () => {
  const lic = (label: string, version: string) => ({
    label,
    raw: `licenseversion:${version}`,
    version: `licenseversion:${version}`,
  });
  const plans = proposeLicensePlans(
    [1, 2].map((n) => ({
      id: String(n),
      title: `Chapter ${n}`,
      pageLicense: lic("ccbyncsa", "40"),
    })),
    lic("ccby", "40"),
  );

  it("offers each plan as a named radio and labels the change table's rows by page", () => {
    render(<LicensePlanModal open plans={plans} onCancel={() => {}} onApply={() => {}} />);

    const group = screen.getByRole("radiogroup", { name: "Choose a plan" });
    expect(within(group).getAllByRole("radio")).toHaveLength(plans.length);

    const table = screen.getByRole("table", { name: /License changes in the/ });
    const rowHeaders = within(table).getAllByRole("rowheader").map((c) => c.textContent);
    expect(rowHeaders.length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^Apply .* Plan$/ })).toBeTruthy();
  });

  it("says when a page for manual review is only missing its version", () => {
    const missing = proposeLicensePlans(
      [{ id: "1", title: "Chapter 1", pageLicense: { label: "ccby", raw: "" } }],
      lic("ccby", "40"),
    );
    render(<LicensePlanModal open plans={missing} onCancel={() => {}} onApply={() => {}} />);
    expect(
      screen.getByText(/no Source or Content license; missing its version/),
    ).toBeTruthy();
  });
});
