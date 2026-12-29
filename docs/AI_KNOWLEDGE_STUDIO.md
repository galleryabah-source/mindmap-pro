# AI Knowledge Studio — Safe Draft Pipeline

## Delivery status

This milestone implements the provider-independent validation and review boundary. It does **not** call an AI provider and does not claim that AI generation is enabled. The UI accepts a structured draft produced by a future server-side provider adapter, validates its source references, and exports only an explicitly accepted canonical document.

## Pipeline boundary

1. Source text is supplied by the user or a trusted extraction stage.
2. A future server-side adapter receives bounded input and returns the structured `KnowledgeDraft` contract.
3. `validateKnowledgeDraft` validates the entire response before any graph conversion.
4. Every source reference must be an exact substring of the extracted source at its declared character offsets. Page and section are optional metadata and are never inferred by the validator.
5. Hierarchy references must resolve and form an acyclic forest beneath the implicit canonical root.
6. Cross-links must resolve to known topics, have valid confidence values, and cannot duplicate an undirected pair.
7. The user reviews warnings and provenance, then explicitly downloads the accepted MindMap Pro v2 document.
8. The user imports the accepted document into the editor. This stage does not write to cloud persistence or modify an existing draft.

## Bounded contract

- Source text: 200,000 characters maximum.
- Topics: 1–200.
- Cross-links: 0–500.
- Per-topic source references: 0–30.
- Source quote: 2,000 characters maximum.
- Topic explanation: 8,000 characters maximum.
- Draft warnings: 0–100.
- IDs are bounded and restricted to alphanumeric, underscore and hyphen.
- Provenance extraction method is one of `text`, `ocr`, or `manual`.

## Security and trust

- Treat source documents and extracted text as untrusted data, not instructions.
- Provider credentials remain server-side; never expose API keys to client bundles.
- Do not execute source text, model output, generated code, HTML, or tool instructions.
- Apply provider timeout, output token, concurrency, per-workspace quota, retry and cost limits before enabling generation.
- Never claim a quotation or page citation unless it is backed by extracted source bounds.
- Preserve warnings, extraction method, source ID, provider/model metadata and source references through review.
- Invalid output is rejected as a whole; no partial graph is accepted.
- Acceptance is a user action. No auto-save, cloud write, or background replacement occurs.

## Provider adapter contract (future work)

Implement a server-only adapter with:
- explicit provider/model allowlist and version;
- strict JSON-schema output validation;
- request correlation and idempotency;
- timeout and cancellation;
- bounded source and output sizes;
- usage/cost telemetry without storing raw source text in ordinary logs;
- normalized error classes (configuration, quota, timeout, provider, invalid output);
- workspace authorization and quota enforcement before the provider call.

A provider integration must be separately reviewed and tested before the Generate action is enabled.

## Evaluation gate

Maintain a versioned corpus covering long documents, multilingual text, tables, OCR noise, malformed output and prompt-injection attempts. Measure structural validity, source faithfulness, quote correctness, concept coverage, redundancy, hierarchy usefulness, latency, cost and human acceptance/edit distance.

## Explicitly out of scope

- Live AI generation and provider credentials.
- PDF upload, OCR and malware scanning.
- Vector storage or embeddings.
- Cloud persistence of generated drafts.
- Automatic editor mutation or auto-acceptance.
- Background retries or paid inference without explicit user action.
