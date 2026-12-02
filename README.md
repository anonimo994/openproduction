# OpenProduction

An open-source workspace for managing film, television, and independent audiovisual productions.

## Project Origin

OpenProduction is an open-source release derived from the Vertoria Studio Core local workspace architecture, extracted into an independent repository to provide a local-first foundation for narrative and audiovisual production management.

## Existing Features

- **Local-First Project Workspace:** Create new portable projects or open existing local project directories in `READ_ONLY` or `READ_WRITE` mode, with a local recent-projects list.
- **Production Structure:** Manage Episode, Scene, and Shot documents alongside legacy SDS 1.0 read-only inspection and safe copy-to-editable migration.
- **Narrative Sources Library:** Import `.txt`, `.md`/`.markdown`, `.docx` (OOXML text extraction), and `.pdf` (PDF.js text-layer extraction) files into `00_SOURCES/` with SHA-256 manifests, normalized text, and block/locator sidecars.
- **Discovery, Entities, Facts & Bible:** Deterministic project discovery proposals, narrative entity candidate review, narrative fact review with source spans, and a Project Bible / Identity Wiki & Timeline workspace.
- **Writing & Adaptation Workspaces:** Integrated rich-text writing workspace and work-scoped adaptation strategy workspace.
- **Optional External Adapters:** Configurable server-side adapters for AI-assisted narrative proposals and video generation (disabled unless explicitly configured via `.env.local`).

## Tech Stack

- **Runtime & Backend:** Node.js (v24+), TypeScript, local HTTP API (`127.0.0.1:4780`), file-based portable project storage.
- **Frontend:** React 19, TypeScript, Vite, ProseMirror, Yjs, Hocuspocus, `@casualoffice/docs`, PDF.js (`pdfjs-dist`), `fflate`, `saxes`, `zod`.
- **Testing & Tooling:** Vitest, Testing Library, jsdom, TypeScript.
- **Windows Folder Picker (optional):** C# helper (`apps/server/windows/FolderPicker/Program.cs`) compiled with the Windows `.NET Framework` `csc.exe`.

## Getting Started

### Prerequisites

- **Node.js 24+**

### Install & Validate

```bash
npm install
npm run typecheck
npm test
npm run build:web
```

### Run Local Server

```bash
npm run server
```

This builds the server and web UI and starts the local server at `http://127.0.0.1:4780/` (API routes under `/api/v1`, public health check at `/health`).

For frontend development with hot reload, run `npm run server` in one terminal and `npm run dev:web` in another (`http://127.0.0.1:5173`).

### Environment Configuration

Copy `.env.example` to `.env.local` if you want to configure optional server-side adapters or custom bind settings. Never commit `.env` or `.env.local` files.

## Known Limitations

- Local single-user workspace; SaaS multi-tenant infrastructure, authentication, and cloud storage are not included.
- Scanned/image-only PDFs are detected as `NO_TEXT_LAYER`; OCR is not implemented.
- `npm run server` on Windows compiles the native folder picker helper using `.NET Framework` `csc.exe`.

## License & Third-Party Notices

Original code in this repository is licensed under the [MIT License](LICENSE) — Copyright (c) 2026 Armando Guzmán Nájar.

Third-party packages listed in `package.json` (including React, Vite, ProseMirror, Yjs, PDF.js, `@casualoffice/docs`, and others) remain subject to their respective open-source licenses and attributions.
