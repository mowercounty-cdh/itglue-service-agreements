// The upload form. Agreements are stored as IT Glue Documents, so the fields
// live here rather than on a flexible asset type. The web app renders this
// list; the Worker validates against it and writes the values into the
// document's text section.

export const AGREEMENT_TYPES = ["Service Agreement", "Maintenance Contract", "Subscription", "Lease", "Other"];

export function buildSchema(env) {
  const departments = String(env.DEPARTMENTS || "")
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
  const fields = [
    { key: "name", name: "Name", kind: "Text", required: true, useForTitle: true, hint: "" },
    { key: "department", name: "Department", kind: "Select", required: true, options: departments, hint: "" },
    { key: "vendor", name: "Vendor", kind: "Text", required: false, hint: "" },
    { key: "agreement-type", name: "Agreement Type", kind: "Select", required: false, options: AGREEMENT_TYPES, hint: "" },
    { key: "start-date", name: "Start Date", kind: "Date", required: false, hint: "" },
    { key: "end-date", name: "End Date", kind: "Date", required: false, hint: "" },
    { key: "annual-cost", name: "Annual Cost", kind: "Number", required: false, decimals: 2, hint: "" },
    { key: "renewal-terms", name: "Renewal Terms", kind: "Textbox", required: false, hint: "" },
    { key: "notes", name: "Notes", kind: "Textbox", required: false, hint: "" },
  ].map((f) => ({ auto: null, decimals: 0, ...f }));
  return {
    storage: "documents",
    fields,
    departmentKey: "department",
    departments,
    titleKey: "name",
  };
}
