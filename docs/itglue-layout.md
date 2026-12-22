# IT Glue layout and the Service Agreements model

Findings from the IT Glue account as of 2026-12-22, and the plan this app is built on.

## What exists today

| Thing | Value |
|---|---|
| Organization | Mower County, id `9456533` (the only organization) |
| Document folder template | ITGlueMSP |
| "Departments" document folder | id `7152007`, 8 child folders, all empty |
| Service Agreements flexible asset type | **created 2026-12-22**, id `436103`, 11 fields (see below) |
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

## Why a flexible asset, not a document

The public IT Glue API cannot create *uploaded file* documents. It can only
create HTML documents, or attach files to records such as flexible assets.
A flexible asset also gives structured fields (vendor, dates, department) that
IT Glue can list, sort, filter and flag on expiry. So each service agreement is
one **Service Agreements** flexible asset with the signed file attached.

The empty Department document folders stay as they are. They can hold
department runbooks or other HTML documents later, but the agreements do not
live there.

## The Service Agreements flexible asset type

The API cannot create flexible asset *types*, so this was created once in the
UI (Admin > Flexible Asset Types > New) on 2026-12-22. Its id is `436103`. The
app reads the type's fields at runtime and renders the form from them, so
field names can be adjusted later without a code change. Only the field kinds
and the keys `department`, `uploaded-by` and `uploaded-on` matter to the code.

| Field | Kind | Settings |
|---|---|---|
| Name | Text | Required, Use for title, Show in list |
| Department | Select | Required, Show in list, Sort and filter. Options: the Org Level 2 department list below, one per line |
| Vendor | Text | Show in list |
| Agreement Type | Select | Options: Service Agreement, Maintenance Contract, Subscription, Lease, Other |
| Start Date | Date | Show in list |
| End Date | Date | Show in list, **Expiration** on (IT Glue then warns before it lapses) |
| Annual Cost | Number | 2 decimals |
| Renewal Terms | Textbox | |
| Notes | Textbox | |
| Uploaded By | Text | Filled automatically by the app with the signed-in user |
| Uploaded On | Date | Filled automatically by the app |

The id is set as `ITGLUE_FLEX_TYPE_ID` in `worker/wrangler.toml`. Field keys
as IT Glue generated them: `name`, `department`, `vendor`, `agreement-type`,
`start-date`, `end-date`, `annual-cost`, `renewal-terms`, `notes`,
`uploaded-by`, `uploaded-on`.

Field kinds the form renders: Text, Textbox, Select, Date, Number, Checkbox,
Percent. Tag, Upload, Password and Header fields are ignored by the form.

### Department options (Org Level 2 list, set 2026-12-22)

The Department field's options are the county's Org Level 2 units, supplied by
IT on 2026-12-22. The eight document folders above predate this list and are
unrelated to the dropdown.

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

To add or rename a department, edit the field's options in IT Glue (Admin >
Flexible Asset Types > Service Agreements). The app picks the change up within
five minutes; no deploy needed.

## Linking departments to service agreements

### Phase 1 (built): Department as a Select field

The Department Select field is the link. It is simple, controlled, and
gives IT Glue native filtering: open the Service Agreements list in IT Glue and
filter or sort on Department. The app:

- builds its department dropdown from the field's options, so adding a
  department is an IT Glue change only;
- shows the signed-in user the existing agreements for the department they pick;
- stamps Uploaded By / Uploaded On so there is an audit trail per record.

Optional access control is available with no code change: set
`DEPARTMENT_GROUP_MAP` in `worker/wrangler.toml` to a JSON map of Entra group
object id to department name(s). A user may then only upload to departments
their groups map to. This needs the `groups` claim on the token (Entra app >
Token configuration > Add groups claim > Security groups). Without the map,
any signed-in user of the tenant may upload to any department.

### Phase 2 (optional later): Departments as their own asset type

If departments need their own data (head, budget code, contact, Entra group id),
create a **Departments** flexible asset type with one record per department and
change the Department field on Service Agreements from Select to **Tag** with
tag type Flexible Asset Type > Departments. The agreement then appears under
the department record's Related Items in IT Glue. The Worker would send the
department asset id instead of a name in that trait. That is a small change in
`worker/src/index.js` where traits are built, plus a lookup of department
records for the dropdown.

### Also worth considering: Vendor as a Tag

The account already has a Vendors flexible asset type. Changing Vendor from
Text to a Tag of that type would link each agreement to its vendor record.
Same mechanism as Phase 2.
