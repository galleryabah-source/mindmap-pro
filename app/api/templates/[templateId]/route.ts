import { getMindMapTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ templateId: string }> },
) {
  const { templateId } = await context.params;
  const template = getMindMapTemplate(templateId);
  if (!template) {
    return Response.json(
      { error: { code: "TEMPLATE_NOT_FOUND", message: "Template tidak ditemukan." } },
      { status: 404, headers: { "Cache-Control": "public, max-age=300" } },
    );
  }

  const document = {
    format: "mindmap-pro",
    version: 2,
    graph: template.graph,
  };
  const filename = `mindmap-pro-${template.id}.json`;

  return new Response(JSON.stringify(document, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
