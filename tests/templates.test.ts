import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/templates/[templateId]/route";
import { parseStoredMapDocument } from "@/lib/domain/document-lifecycle";
import { getMindMapTemplate, listMindMapTemplates } from "@/lib/templates";

describe("mind map template library", () => {
  it("exposes a non-empty catalog with unique stable IDs", () => {
    const templates = listMindMapTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(3);
    expect(new Set(templates.map((template) => template.id)).size).toBe(templates.length);
    for (const template of templates) {
      expect(template.name.trim()).not.toBe("");
      expect(template.description.trim()).not.toBe("");
    }
  });

  it("keeps every template valid under the canonical graph contract", () => {
    for (const template of listMindMapTemplates()) {
      const parsed = parseStoredMapDocument({
        format: "mindmap-pro",
        version: 2,
        graph: template.graph,
      });
      expect(parsed.title).toBe(template.graph.title);
      expect(parsed.nodes).toHaveLength(template.graph.nodes.length);
      expect(parsed.nodes.some((node) => node.id === "root")).toBe(true);
    }
  });

  it("downloads a canonical v2 document for a known template", async () => {
    const template = listMindMapTemplates()[0];
    const response = await GET(
      new Request(`http://localhost/api/templates/${template.id}`),
      { params: Promise.resolve({ templateId: template.id }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-disposition")).toContain(`mindmap-pro-${template.id}.json`);
    const document = await response.json();
    expect(parseStoredMapDocument(document).title).toBe(template.graph.title);
  });

  it("returns 404 for an unknown template without leaking catalog details", async () => {
    expect(getMindMapTemplate("unknown-template")).toBeNull();
    const response = await GET(
      new Request("http://localhost/api/templates/unknown-template"),
      { params: Promise.resolve({ templateId: "unknown-template" }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "TEMPLATE_NOT_FOUND", message: "Template tidak ditemukan." },
    });
  });
});
