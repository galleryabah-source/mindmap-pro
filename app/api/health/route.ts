export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { status: "ok", service: "mindmap-pro" },
    {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
      },
    },
  );
}
