import { NextRequest } from "next/server";
import {
  handleGetCodeLinks,
  handlePostCodeLinkAction,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetCodeLinks(req);
}

export async function POST(req: NextRequest) {
  return handlePostCodeLinkAction(req);
}
