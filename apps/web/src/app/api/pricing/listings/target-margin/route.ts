import { NextRequest } from "next/server";
import { handlePostListingTargetMargin } from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handlePostListingTargetMargin(req);
}
