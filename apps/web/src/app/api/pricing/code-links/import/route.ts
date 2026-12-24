import { NextRequest } from "next/server";
import { handlePostCodeLinksImport } from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handlePostCodeLinksImport(req);
}
