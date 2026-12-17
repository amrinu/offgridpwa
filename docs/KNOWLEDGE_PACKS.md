# Authoring Custom Knowledge Packs

OffgridPWA separates application code from organizational policy data. Any team can load its own documents and topic taxonomy without changing source code.

## Option 1: Live Management in Admin Console

Open `/admin` -> **Policy Library**:
1. Open **Categories** to create, rename, or remove topic categories.
2. Upload `.pdf`, `.png`, `.jpg`, `.webp`, `.md`, `.txt`, `.csv`, or `.json` files, or author a guide manually.
3. Review extracted metadata (`documentCode`, `sectionCode`, `effectiveDate`, verbatim clauses, key rules), link any older policies this guide supersedes, and publish.
4. Connected clients receive the updated index immediately via SSE; offline clients sync on reconnect.

## Option 2: Compile a Pack via CLI (`npm run pack:build`)

For Git-tracked policy repositories or immutable container images, place documents in category folders:

```text
org-policies/
├── pack.config.json          # Optional pack metadata, categories, and default branding
├── clinical-protocols/
│   ├── CLN-2026-01-triage.md
│   └── CLN-2026-02-cold-chain.pdf
├── safety-compliance/
│   └── SAF-2026-01-incident-response.md
└── hr-policies/
    └── HR-2026-04-leave-travel.md
```

### Markdown Frontmatter

```markdown
---
document_code: "CLN-2026-01"
section_code: "Sec. 3.1"
title: "Emergency Triage and Stabilization"
category: "clinical-protocols"
effective_date: "2026-02-01"
policy_status: "active"
---

# Emergency Triage and Stabilization

> "All Category 1 red-tag patients must receive airway and vital assessment within 5 minutes of arrival."

- Category 1 (Immediate): Assess within 5 minutes.
- Category 2 (Urgent): Assess within 15 minutes.
- Category 3 (Standard): Assess within 60 minutes.
```

### Optional `pack.config.json`

```json
{
  "packName": "Operations Policy Manual",
  "packVersion": "2026.2.0",
  "description": "Approved operational and safety procedures",
  "branding": {
    "appName": "OpsGuide",
    "organizationName": "Example Operations",
    "welcomeHeadline": "What procedure do you need to verify?",
    "primaryColor": "#0F6B51"
  },
  "categories": [
    {
      "id": "clinical-protocols",
      "label": "Clinical Protocols",
      "shortLabel": "Clinical",
      "description": "Triage, cold-chain storage, and medication administration",
      "keywords": ["triage", "patient", "cold chain", "medication"]
    }
  ]
}
```

### Compile and Run

```bash
npm run pack:build -- --input ./org-policies --output ./org-pack
KNOWLEDGE_PACK_DIR=./org-pack npm start
```

With Docker Compose, mount the compiled output read-only:

```yaml
environment:
  KNOWLEDGE_PACK_DIR: /app/knowledge-pack
volumes:
  - ./org-pack:/app/knowledge-pack:ro
```
