# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install              # Install dependencies (runs postinstall scripts for electron-rebuild patch + Monaco copy)
npm run dev              # Start Vite dev server (http://localhost:5173)
npm run build            # Typecheck (tsc) + build web assets to dist/
npm run dist             # Build + package Electron app (output to release/)
npm run build:ime        # Build IME helper for Windows (requires .NET 6 SDK)
```

### Releasing

1. Push a branch named `release/<version>`. `windows-check.yml` builds the installer, lets the released version update itself to it on Windows and tries the result (`scripts/check-windows-app.mjs`).
2. When it is green, push the tag `v<version>`. `release.yml` builds for Windows and macOS and puts the files into a draft release.
3. Publish the draft by hand. From then on every installed app offers the update when it starts, and a new major or minor version is forced.

## Architecture

**Electron + Vite + React + TypeScript** desktop app. No router — `App.tsx` uses an in-component `AppMode` state machine (`landing → teacher_login → teacher_dash`, `landing → student_login → student_exam`).

### Layers

- **`App.tsx`** — Top-level state machine. Owns the current `ExamConfig`, AI provider and settings, theme, the exam draft of a sitting student, and the app updater. Teacher login and exam start both need a fresh config from the cloud; there is no built-in fallback paper.
- **`components/`** — Screens: `OpeningScreen.tsx`, `TeacherDashboard.tsx` (settings, question bank, AI keys), `ReportManager.tsx` + `ReportPreview.tsx` (reports), `StudentExam.tsx` (answering), `HandInScreen.tsx` (delivering and grading), `ExamResult.tsx`. Shared: `CodeEditor.tsx`, `CodeDiffViewer.tsx`, `TerminalOutput.tsx`, `QuestionImage.tsx`, `Modal.tsx`, `ImageModal.tsx`, `ui.tsx`.
- **`hooks/useExam.ts`** — One sitting: answers, clock, pausing after 30 s offline, autosave, hand-in, delivery retries, grading. The draft lives in a ref and is written to disk on every change.
- **`hooks/usePythonRunner.ts`** + **`services/pyodideService.ts`** + **`services/pythonWorker.js`** — Run student code in a Web Worker with Pyodide. Blocking `input()` uses `SharedArrayBuffer` + `Atomics.wait`, which needs the COOP/COEP headers set in `electron/main.js`. The worker removes network access before student code runs.
- **`hooks/useCloudExamConfig.ts`** — Keeps the config in step with the cloud. **`hooks/useStoredExams.ts`** — sends sheets that could not be delivered earlier.
- **`services/examSessionService.ts`** — Drafts (`exam-draft-*` IPC, localStorage in a browser) and calls to the `exam-session` function: `start`, `reconnect`, `submit`, `result`.
- **`services/gradingService.ts`** — Grades a sheet question by question with retries. A question the AI could not grade stays "待评分" (`gradingStatus: 'pending'`), never 0 points. Also used by the teacher to grade a stored sheet again.
- **`services/aiService.ts`** — Prompts, parsing and score calculation. Scores are clamped to the rubric; unusable AI answers raise an error. **`aiCloudService.ts`** talks to the edge functions, **`aiTypes.ts`** holds the provider list.
- **`services/adminDataService.ts`** — Teacher calls to `admin-exam-data` (list, load, save, delete reports, save the config). **`functionClient.ts`** — fetch wrapper with timeouts and error codes for all edge functions.
- **`services/cloudService.ts`** — Direct Supabase access with the public key: read the config, upload pictures, feedback and ratings.
- **`services/examConfigService.ts`** — Normalizes configs, `describePaperProblem()` (why a paper cannot be used), `buildExamQuestions()` (random or manual).
- **`services/reportList.ts`**, **`reportExport.ts`**, **`reportText.ts`**, **`fileExport.ts`** — Grouping, sorting and searching reports; .xlsx, ZIP and .txt export.
- **`services/electronBridge.ts`** — `getIpc()`, null in a normal browser. `index.html` renames Electron's `require` to `electronRequire`.

### Electron main process (`electron/main.js`)

- Borderless `BrowserWindow` over the work area with `nodeIntegration: true`, `contextIsolation: false`, `webSecurity: false`. DevTools are disabled in packaged builds.
- IPC: `exam-draft-save|remove|list` (answers in `userData/exam-drafts`), `device-info` (LAN IPs, computer name), `exam-security-set` (locks the window during an exam) with `exam-security-warning` events back, `appimg-cache` (picture cache behind the `appimg://` protocol), `export-report-to-desktop`, and the updater channels.

### Supabase backend

- **Edge functions** (`supabase/functions/`): `exam-session` (students), `admin-exam-data`, `admin-get-ai-settings`, `admin-upsert-ai-settings` (teachers), `ai-proxy` (both). Teacher functions check the `x-admin-password` header against the hash in the newest `question_bank` row.
- **Tables**: `question_bank` (every save adds a row, the newest one counts), `exam_reports` (`report_json` plus generated columns for the list), `exam_ip_records`, `ai_provider_settings`, `exam_feedback_tickets`, `satisfaction_ratings`.
- **Deployment order and permissions**: `supabase/README.md`. After `v1_6_lockdown.sql` the public key can only read the config and insert reports without a `sessionId` (for 1.5 clients).

### Data flow

1. On load the app reads the newest config from the cloud. Without it no exam can start and the back office stays closed.
2. A teacher saves settings or questions through `admin-exam-data`. The save carries the version it is based on; a newer one in the cloud leads to a conflict dialog instead of an overwrite. `question_bank.previous_id` is unique, so of two saves at the same moment only one counts.
3. A student logs in with name, 11-digit ID and access key. `exam-session` checks the key and the retake rule and records IP, LAN IP and computer name.
4. During the exam every change is saved on the PC. After a crash the same student can go on with the remaining time.
5. Hand-in: the sheet is stored first (`submit`; the local draft is deleted only after a receipt with a `reportId`), then graded on the student's PC through `ai-proxy`, then the scores are stored (`result`). The server keeps one report per `sessionId`.
6. Reports whose grading failed show as "待评分"; the teacher can grade them again. A new grading carries the `gradedAt` it is based on and is refused when the sheet was graded elsewhere in the meantime.

### AI Provider model

Five providers: `deepseek`, `openai`, `qwen`, `moonshot`, `gemini`, each with an API key and a model name in `ai_provider_settings`. Keys never reach a client, the back office only sees the last four characters. Grading asks for structured JSON: a completion between 0 and 1 for every ability point of the question's rubric.

### Theme

Light/dark toggle stored in `localStorage` key `app_theme`. Applied via `document.documentElement.dataset.theme`. Tailwind CSS with `tailwind.config.js`.
