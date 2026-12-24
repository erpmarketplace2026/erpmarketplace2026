import { NextRequest } from "next/server";
import {
  handleGetProfiles,
  handlePostProfile,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetProfiles(req);
}

export async function POST(req: NextRequest) {
  return handlePostProfile(req);
}
