# IT Glue layout and the Service Agreements model

Findings from the IT Glue account as of 2026-12-22, and the plan this app is built on.

## What exists today

| Thing | Value |
|---|---|
| Organization | Mower County, id `9456533` (the only organization) |
| Document folder template | ITGlueMSP |
| "Departments" document folder | id `7152007`; agreements are filed under it per department |
| Service Agreements flexible asset type | id `436103`, created then retired 2026-12-22 (see Decision) |
| Existing flexible asset types | AD, Backup, Vendors (id `419674`), Licensing, Grants Funding, and others |
| Existing agreement-like files | Uploaded file documents (PDF/DOCX) at the org root, for example "Vendor Intake Form.docx" |

Department folders under `7152007`:

| Folder id | Department |
|---|---|
| 7152012 | Administration |
| 7152016 | Auditor-Treasurer |
| 7152018 | Elections |
| 7152020 | Finance |
| 7152022 | Health & Human Services |
| 7152025 | Public Works |
| 7152026 | Recorder |
| 7152029 | Sheriff & Jail |

## Decision (2026-12-22): Documents, not a flexible asset

The first build stored agreements in a **Service Agreements** flexible asset
type (id `436103`). It was changed to IT Glue **Documents** the same day because
IT Glue's approval tooling only works on documents:

- Flags exist only on documents. The flag control is absent from flexible
  asset records and the API has no flags resource.
- Workflows with an *instant* trigger exist for Document (published or
  updated), Flag (added, updated, removed), Password and Password Access.
  Flexible assets get only the scheduled Expiration trigger, which runs once
  every 24 hours.
- A flag type can be marked *default*. Tested 2026-12-22: the default is only
  preselected in the web UI's new-document form; a document created through the
  API arrives with no flag. The "needs approval" workflow therefore keys on
  the document name prefix instead of a flag.

The flexible asset type `436103` is kept for now but unused; delete it once the
document flow has run for a while.

## Where agreements live

```
Departments  (folder 7152007)
└── <Department>                 one of the 31 Org Level 2 departments
    └── Service Agreements
        └── <agreement name>     a Document with the signed file attached
```

The Worker creates the department and "Service Agreements" folders on first
use (`POST /organizations/:id/relationships/document_folders`). The department
list is the `DEPARTMENTS` variable in `worker/wrangler.toml`.

Each document's body is a text section with the form values (vendor,
agreement type, start and end dates, annual cost, renewal terms, notes),
the uploader's name and account, the upload date and the file name. The
document is published straight away so the attachment is visible to readers.

## Approval flow

| Step | Who | Where |
|---|---|---|
| Upload | Staff member | The web app; the Worker creates and publishes the document. |
| IT emailed | Workflow "Service agreement filed - needs IT approval" | Trigger Document published, filter Name starts with `Service Agreement -`. The default flag type is not applied to API-created documents, so the name prefix stands in for it. |
| Review | IT | Open the document, read the attachment, change the flag to *IT approved* or *Rejected*. |
| Owner emailed | Workflow "Service agreement approved" | Trigger Flag added, filter flag type = IT approved. Recipient: Ashley Lunt. |
| Rejection emailed | Workflow "Service agreement rejected" | Trigger Flag added, filter flag type = Rejected. |

## Department list (Org Level 2, set 2026-12-22)

The Department dropdown lists the county's Org Level 2 units, supplied by IT
on 2026-12-22. Each becomes a folder under Departments the first time an
agreement is filed for it. The eight folders that already existed predate this
list; the ones with matching names (Finance, for example) are reused.

- 005-Board of Commissioner
- Assessor
- Attorney
- Auditor/Treasurer
- Bailiff/Driver/Guard
- Civil Defense
- Community Health
- Coordinator
- Correctional Service
- Courts
- Dispatch
- Dispatch Records
- Election
- Environmental Services
- Facilities
- Finance
- GIS
- Human Resources
- Hwy Administration
- Hwy Const-Eng
- Hwy Maintenance
- Hwy Shop
- Income Maintenance Admin
- Information Technology
- Jail
- Recorders
- Sheriff
- Social Services
- Solid Waste
- Tax Payer Services
- Veterans Services

To add a department, add it to `DEPARTMENTS` in `worker/wrangler.toml` and
push; the deploy takes about a minute. Renaming one should go with renaming
its folder in IT Glue, or the old and new names will both have folders.

