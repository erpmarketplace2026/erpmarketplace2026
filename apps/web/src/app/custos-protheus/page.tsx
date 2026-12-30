import React from "react";
import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth/context";
import { CustosProtheusWorkspace } from "@/components/custos-protheus/CustosProtheusWorkspace";

export const dynamic = "force-dynamic";

export default async function CustosProtheusPage() {
  const auth = await getAuthContext();
  if (!auth) {
    redirect("/login?redirect=/custos-protheus");
  }

  return <CustosProtheusWorkspace />;
}
