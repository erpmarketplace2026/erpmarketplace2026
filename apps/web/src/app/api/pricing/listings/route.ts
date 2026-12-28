import { NextRequest } from "next/server";
import {
  handleGetPricingListings,
  handlePostPricingSimulation,
} from "@/lib/pricing/api-handlers";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleGetPricingListings(req);
}

export async function POST(req: NextRequest) {
  return handlePostPricingSimulation(req);
}
