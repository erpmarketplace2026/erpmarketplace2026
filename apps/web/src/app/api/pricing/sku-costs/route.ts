import { NextRequest } from "next/server";
import { handlePostSkuCosts } from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handlePostSkuCosts(req);
}
