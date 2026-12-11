# Official Indian Government Legal Metrology Gazette PDFs (Demo Reference Pack)

These PDFs were downloaded directly from official Government of India portals (`consumeraffairs.gov.in` and `megweights.gov.in`) and verified with PyMuPDF (`pymupdf`) to contain clean extractable statutory text under the 25 MB upload limit.

## Included Gazette Notifications

| File | Notification / Source | Size | Highlights for Live Demo |
| :--- | :--- | :--- | :--- |
| **`LM_Packaged_Commodities_Amendment_2017.pdf`** | Gazette of India `G.S.R. 629(E)` (23 June 2017) — sourced from `megweights.gov.in/acts/PCR_Amendment_2017.pdf` | 1.36 MB (14 pages) | Country of Origin (`Rule 6(1)(aa)`), MRP `"Inclusive of all taxes"` syntax, Principal Display Panel 40% area rules, Fifth Schedule table |
| **`LM_Amendment_GSR779E_2021.pdf`** | Gazette of India `G.S.R. 779(E)` (2021) — sourced from `consumeraffairs.gov.in` | 1.42 MB (4 pages) | Promotional package rules & Consumer Protection Act 2019 alignment |
| **`LM_Amendment_GSR456E_2023.pdf`** | Gazette of India `G.S.R. 456(E)` (2023) — sourced from `consumeraffairs.gov.in` | 1.09 MB (3 pages) | Electronics QR code disclosure rules (*"scan the QR code for the size and dimension..."*) |
| **`LM_Amendment_Oct2023_Combination_Packages.pdf`** | Gazette of India (6 Oct 2023, `6329 GI/2023`) — sourced from `consumeraffairs.gov.in` | 1.20 MB (5 pages) | Combination packages & spare-parts retail price + net quantity rules |
| **`LM_PC_ECommerce_Amendment_2026.pdf`** | Gazette of India (9 Sept 2026) — sourced from `consumeraffairs.gov.in` | 1.43 MB (7 pages) | E-Commerce platform disclosures & sponsored listing transparency |

---

## Live Demo Flow Using These PDFs

1. Open **Rules & Knowledge** (`/rules`).
2. Click **Upload Statutory PDF** and pick e.g. `samples/regulatory/LM_Packaged_Commodities_Amendment_2017.pdf` or `LM_Amendment_GSR456E_2023.pdf`.
3. Click **Draft Proposed Rules** on the indexed document card (or search for `"QR code"`, `"country of origin"`, or `"combination package"`).
4. Click **Customize & Add as Rule** on any extracted clause, tweak keywords / regex / severity / confidence gate, and test it in the live Sandbox Tester before saving.
5. Run an inspection on a package image — the newly created custom rule evaluates live alongside the built-in 2011 rules and appears in findings + visual PDF reports.
