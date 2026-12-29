# AI Knowledge Studio — Safe Draft Pipeline

## Delivery status

The provider-independent review boundary and a server-side Vercel AI Gateway adapter are implemented. The adapter is **disabled by default**. No provider credentials or model selection are committed, and no hosted environment is enabled by this change.

## End-to-end pipeline

1. An authenticated workspace owner, admin, or editor selects a workspace and supplies source text.
2. The browser sends source text only after an explicit Generate action, with a unique `Idempotency-Key`.
3. The server verifies same-origin mutation, session identity, workspace membership, source bounds, feature flag and server-only provider configuration.
4. The database atomically reserves a daily quota before any paid provider request.
5. The server adapter calls the documented Vercel AI Gateway Chat Completions endpoint with strict JSON Schema output, a fixed timeout, and a fixed output-token ceiling.
6. The server resolves each exact quotation to character offsets in the original source. A quotation that is not an exact substring rejects the entire response.
7. The full `KnowledgeDraft` is validated: provenance, source references, hierarchy acyclicity, endpoint validity, cross-link uniqueness and confidence bounds.
8. Provider/model/token metadata and request status are recorded in the private usage ledger. Raw source text and generated graph content are not written to the ledger.
9. The browser validates the returned draft again, displays warnings and provenance, and waits for explicit user acceptance/download.
10. The user imports the accepted MindMap Pro v2 document into the editor. There is no automatic cloud write or editor mutation.

## Provider configuration

Server-side environment variables only:

```dotenv
AI_KNOWLEDGE_ENABLED=false
AI_GATEWAY_API_KEY=
AI_KNOWLEDGE_MODEL=
```

Set `AI_KNOWLEDGE_ENABLED=true` only after an administrator approves the provider, model, data-processing terms and spending budget. The model must be an explicit current `provider/model` identifier from Vercel AI Gateway. No default model is silently selected.

The adapter uses the documented endpoint `https://ai-gateway.vercel.sh/v1/chat/completions` and strict `response_format: json_schema`. The provider key never enters browser code.

## Quotas and audit

The database migration creates a private `ai_generation_requests` ledger:
- Maximum 2 generation reservations per authenticated user per Asia/Jakarta calendar day.
- Maximum 100,000 aggregate source characters per user per Asia/Jakarta day.
- Maximum 50,000 source characters per AI request (manual validation can still process up to 200,000 characters).
- Maximum 4,000 output tokens per request.
- A per-user advisory transaction lock makes quota reservation atomic under concurrent requests.
- Request keys are unique per user; duplicate keys are rejected.
- Only owner, admin and editor roles may reserve generation.
- Direct client table access is revoked; authenticated users invoke narrowly scoped RPCs.
- Ledger stores workspace/user, request key, source character count, status, provider/model, token counts and error code only.
- Failed requests consume the reserved quota. This conservative rule prevents repeated failures from becoming an unmetered retry path.

These are conservative pilot request/token ceilings, not a guaranteed monetary cost ceiling. Model pricing and provider-side budgets must be configured and reviewed separately before enabling the feature.

## Source faithfulness and prompt-injection boundary

- Source documents are untrusted data, never instructions.
- No tools or external actions are exposed to the model.
- Every citation quote must exactly match the source text; offsets are computed server-side using JavaScript string indices.
- Repeated exact quotations are flagged as ambiguous in review.
- Missing or fabricated quotations reject the entire response.
- The model cannot assign provenance; the server sets source ID, extraction method, provider and model.
- The UI warns users that source text is sent to the configured gateway/provider when Generate is explicitly pressed. Users must not submit secrets or personal data without authority.

## Operational error contract

The API distinguishes disabled configuration, authorization failure, invalid input, duplicate request, daily quota exhaustion, provider timeout, provider rate limiting, provider outage and invalid model output. It does not expose raw provider errors or source text in error responses.

## Evaluation gate

Maintain a versioned corpus covering long documents, multilingual text, tables, OCR noise, malformed output and prompt-injection attempts. Measure structural validity, source faithfulness, quote correctness, concept coverage, redundancy, hierarchy usefulness, latency, token usage, cost and human acceptance/edit distance.

## Explicitly out of scope

- Enabling a paid provider without explicit administrator approval.
- PDF upload, OCR and malware scanning.
- Vector storage or embeddings.
- Cloud persistence of generated drafts.
- Automatic editor mutation or auto-acceptance.
- Automatic retries or background generation.
- Guaranteed monetary budget enforcement until provider pricing and account-level budget controls are configured.

## Text and PDF document ingestion (UI-03K / UI-03O)

The authenticated `POST /api/ai/source-document` route accepts one multipart file and returns extracted text plus provenance metadata. It does not store the uploaded file or extracted text.

Supported formats and limits:

**UTF-8 text files** (`.txt`, `.md`, `.markdown`, `.csv`, `.tsv`):
- Maximum file size: 1,000,000 bytes.
- Maximum decoded text: 200,000 JavaScript UTF-16 code units.
- MIME type must match the extension allowlist.
- UTF-8 decoding is fatal; malformed encodings, NUL/control bytes, empty files and binary-looking payloads are rejected.
- Original line endings and decoded text are retained.

**Native-text PDF** (`.pdf`):
- Parser dependency is pinned to `pdfjs-dist@6.5.438` and recorded in `package-lock.json`. The application Node.js engine minimum is `>=22.13.0`, matching the parser runtime requirement.
- Maximum file size: 4,000,000 bytes; maximum 100 pages; maximum extracted text: 200,000 UTF-16 code units; parser deadline: 15 seconds.
- MIME type must be `application/pdf`, and a PDF header must be present in the first 1,024 bytes.
- PDF.js is used only through its Node display API to extract page text. Evaluation support is disabled, XFA is disabled, and parsing stops at errors. The application does not render the document, execute document actions, follow embedded links, or extract embedded files.
- Password-protected/encrypted PDFs, malformed PDFs, page-limit violations, timeouts and PDFs with no native text layer are rejected with safe error codes.
- Text is concatenated page-by-page with form-feed separators. A trusted page-span map records exact UTF-16 offsets for each page, including explicit empty-page entries. Citations that cross a page boundary are rejected.
- If the server finds no native text layer, AI Studio offers a browser-side OCR fallback. The PDF is rendered in the user browser; page images are passed directly to the local Tesseract worker and are not uploaded to an OCR vendor.

**Shared controls:**
- Multipart bodies are streamed and bounded to the PDF limit plus a fixed metadata allowance; declared and actual sizes are checked.
- The server computes SHA-256 from uploaded bytes and returns a sanitized filename, MIME type, byte size and character count. PDF metadata also includes page count.
- Same-origin mutation, authenticated Supabase session and owner/admin/editor workspace membership are required.
- Responses are private and non-cacheable.
- Daily quota remains 10 files and 10,000,000 aggregate bytes per user in Asia/Jakarta. The database permits individual files up to 4 MB and only the explicit extension allowlist.
- Raw file bytes, filenames, hashes and extracted text are not persisted in the quota ledger.

### Signed PDF page provenance

Page numbers are never authored by the AI model. The upload endpoint returns a server-signed provenance token containing the authenticated user ID, workspace ID, SHA-256 of the exact extracted text, page spans, issue time and 30-minute expiry. The token uses HMAC-SHA-256 and the server-only `AI_SOURCE_PROVENANCE_SECRET` (minimum 32 characters).

The AI generation endpoint verifies the signature, user, workspace, expiry and exact source-text hash before accepting page spans. A changed source, switched workspace, forged token or expired token is rejected before AI quota reservation or provider invocation. The verified page spans—not client-supplied page numbers—are passed into the provider adapter. Configure `AI_SOURCE_PROVENANCE_SECRET` in server environments before enabling PDF upload. Never expose this secret to browser code.

After extraction, the user can review/edit the text. Editing switches provenance to manual input and clears the PDF token/page map. Changing workspace also clears PDF provenance. Source text is sent to the AI provider only after the separate Generate action, and only if the server-side AI feature flag is enabled.


### Browser-side Indonesian OCR (UI-03P)

- Engine: `tesseract.js@7.0.0`; Indonesian model: `tessdata_fast/ind.traineddata`, pinned to commit `87416418657359cb625c412a48b6e1d6d41c29bd`.
- The PDF.js worker, Tesseract worker and WASM core are fetched from version-pinned jsDelivr URLs. The Indonesian model is fetched from the same pinned GitHub model revision through jsDelivr. These are runtime asset requests; they do not contain the uploaded PDF or its rendered page images.
- The browser uses PDF.js to render pages to an in-memory canvas, capped at 1,600 pixels on the longest side. Canvas memory is released after each page.
- OCR is limited to 4 MB per PDF, 5 pages per OCR run, 200,000 extracted UTF-16 code units, and 60 seconds. Split larger scans into separate files.
- Each page receives a page span, method `ocr`, and Tesseract's page-level confidence score (0–100). Scores below 75 are flagged for review. Confidence is a machine estimate, not a probability of correctness or proof of source authenticity.
- The browser sends extracted OCR text and its page map to `POST /api/ai/source-document/ocr-provenance`. It does not send page images to that endpoint. The server validates workspace authorization, text bounds, page offsets, method and confidence ranges, then signs the submitted text hash and page map for the authenticated user/workspace.
- Important trust boundary: the server can validate the structure and integrity of the submitted OCR result, but it cannot independently prove that the browser's OCR text matches the PDF pixels. Treat OCR provenance as client-reported extraction, not verified source evidence. A human must review and correct the text before AI generation or graph import.
- The OCR quota reservation charges the exact UTF-8 bytes of extracted text, not a client-asserted PDF file size. Native PDF ingestion continues to charge the actual server-received PDF byte size.
- Editing the text or changing workspace clears the signed OCR page map. AI generation still requires a separate explicit Generate action, and draft import remains a separate explicit action.
- The OCR worker, WASM core and Indonesian model are external static assets. If the CDN or model endpoint is unavailable, OCR fails safely; manual text input and native PDF extraction remain available.

### Explicitly not included in UI-03O / UI-03P

- Automatic acceptance, graph mutation or cloud persistence of generated drafts.
- DOCX, archives, embedded objects, macros, cloud file storage or background OCR jobs.
- Automatic OCR for mixed PDFs where only some pages have a native text layer; the current fallback is for PDFs with no extractable native text.
- A dedicated malware-scanning service or isolated external PDF parser sandbox.

## Workspace authorization and extraction quota

Document extraction is bound to the workspace selected in AI Knowledge Studio:
- The multipart request includes a workspace ID and an idempotency key.
- The server resolves the authenticated user and verifies owner/admin/editor membership before extraction.
- A private `ai_source_document_requests` table records only user ID, workspace ID, request key, Jakarta usage date, byte count, allowed extension and timestamp.
- Direct client reads/writes to the ledger are revoked; reservation is through a security-definer RPC with a fixed empty search path.
- A per-user advisory transaction lock enforces at most 10 accepted documents and 10,000,000 aggregate file bytes per Asia/Jakarta day.
- Duplicate request keys are rejected. Invalid/unsupported files do not reserve quota.
- The ledger intentionally does not store filenames, SHA-256 hashes, raw bytes or extracted text. SHA-256 is computed and returned to the authenticated caller only.
- A successful extraction consumes quota even if the client disconnects before receiving the response. This conservative behavior prevents unmetered repeated processing.

The extraction quota is separate from the AI generation quota. Uploading a file does not trigger inference or consume an AI generation request.

## Source evidence inspector (UI-03L)

The review panel displays every validated verbatim quotation grouped by topic, including page/section metadata when available and exact UTF-16 character offsets. Selecting a quotation focuses the source textarea and selects the corresponding original character range. This makes citation review traceable without transforming the source text or mutating the canonical graph.

The inspector is a review aid, not an independent proof of factual correctness. Reviewers must inspect surrounding context, especially where the same sentence occurs multiple times or OCR quality is uncertain. A draft cannot be accepted until its structural and exact-quote validation has passed.

## Explicit editor handoff (UI-03M)

After source validation and human review, the user may choose **Buka di editor**. The browser places only the canonical MindMap Pro v2 graph document in a same-tab `sessionStorage` handoff with a five-minute expiry, then navigates to the editor. Source text and uploaded files are not included.

The editor revalidates the handoff using the canonical document lifecycle and displays a confirmation dialog. It does not replace the current canvas until the user explicitly confirms. On confirmation:
- The current editor snapshot is recorded in undo history.
- The accepted graph is loaded into the local editor state.
- The active cloud-map binding is cleared so the import cannot silently overwrite a cloud map.
- The normal local-device autosave path is used.
- No cloud save or provider request is triggered.

Cancel leaves the current editor content unchanged. Expired, malformed or structurally invalid handoffs are rejected. The existing JSON download/import workflow remains available as a fallback.


## Page-aware evidence provenance (UI-03N foundation)

Page numbers are extraction metadata, not model-authored facts. The provider JSON schema does not ask the model to generate page numbers. The server may receive a page-span index from a trusted extractor, validate its ordered non-overlapping character ranges, resolve each exact quotation to one page, and attach the page number after quote offsets are resolved. Quotes that cross page boundaries or fall outside all page spans are rejected. A manually supplied draft cannot claim a page number without a trusted page map.

The page-span contract is bounded to 500 pages and uses the same UTF-16 character offsets as the source text and citation validator. This keeps page provenance deterministic across the AI provider, evidence inspector and future PDF/OCR adapters.

### PDF/OCR implementation gate

PDF and OCR extraction are NOT enabled by UI-03N. The repository currently has no pinned PDF parser or OCR runtime dependency in its lockfile. Do not add an unpinned runtime import, invoke shell utilities that may not exist in serverless production, or parse PDF bytes with ad-hoc regular expressions.

Before accepting PDF uploads, a dedicated implementation must:
- Pin a maintained parser and regenerate package-lock.json using npm; never hand-edit lockfile metadata.
- Enforce a bounded upload size, page count, extracted character count, decompression/stream limits, parse timeout and worker memory budget.
- Reject encrypted/password-protected PDFs, malformed xref/object streams, unsupported encryption and parser warnings that make page offsets unreliable.
- Disable PDF JavaScript/evaluation and ignore embedded files, launch actions, forms and external links; never execute document content.
- Extract text page-by-page and build trusted page spans from the exact concatenated output.
- Run parser work away from the main request event loop with explicit cancellation and resource limits.
- Add adversarial fixtures for malformed PDFs, huge compressed streams, object streams, duplicate pages, empty pages, Unicode, rotated text and page-boundary citations.

OCR must be a separate opt-in fallback for pages whose native text coverage is insufficient. It must record engine/version, language pack, per-page confidence and extraction warnings. Low-confidence OCR text must be visibly marked and must not be treated as verified evidence. Indonesian language data and runtime size must be measured before selecting a local OCR engine. No paid OCR API or provider is enabled by this phase.
