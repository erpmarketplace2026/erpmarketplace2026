import { NextRequest } from "next/server";
import { handlePostFormulaPreview } from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handlePostFormulaPreview(req);
}
