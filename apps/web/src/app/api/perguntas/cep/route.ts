import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { formatCep, type CepAddressInfo } from "@/lib/perguntas/cep-and-freight";

export const dynamic = "force-dynamic";

const cepCache = new Map<string, { address: CepAddressInfo; expiresAt: number }>();
const CEP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function GET(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const rawCep = request.nextUrl.searchParams.get("cep") ?? "";
  const digits = rawCep.replace(/\D/g, "");
  if (digits.length !== 8) {
    return NextResponse.json(
      { success: false, error: "Informe um CEP válido com 8 dígitos." },
      { status: 400 }
    );
  }

  const cached = cepCache.get(digits);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json({ success: true, address: cached.address });
  }

  // 1. Tenta ViaCEP
  try {
    const vcRes = await fetch(`https://viacep.com.br/ws/${digits}/json/`, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (vcRes.ok) {
      const vc = await vcRes.json().catch(() => null);
      if (vc && !vc.erro && vc.uf && vc.localidade) {
        const address: CepAddressInfo = {
          cep: digits,
          formattedCep: formatCep(digits),
          uf: String(vc.uf).toUpperCase(),
          city: String(vc.localidade),
          neighborhood: vc.bairro ? String(vc.bairro) : null,
          street: vc.logradouro ? String(vc.logradouro) : null,
          source: "viacep",
        };
        cepCache.set(digits, { address, expiresAt: Date.now() + CEP_CACHE_TTL_MS });
        return NextResponse.json({ success: true, address });
      }
    }
  } catch {
    // Fallback para BrasilAPI
  }

  // 2. Fallback BrasilAPI
  try {
    const baRes = await fetch(`https://brasilapi.com.br/api/cep/v1/${digits}`, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (baRes.ok) {
      const ba = await baRes.json().catch(() => null);
      if (ba && ba.state && ba.city) {
        const address: CepAddressInfo = {
          cep: digits,
          formattedCep: formatCep(digits),
          uf: String(ba.state).toUpperCase(),
          city: String(ba.city),
          neighborhood: ba.neighborhood ? String(ba.neighborhood) : null,
          street: ba.street ? String(ba.street) : null,
          source: "brasilapi",
        };
        cepCache.set(digits, { address, expiresAt: Date.now() + CEP_CACHE_TTL_MS });
        return NextResponse.json({ success: true, address });
      }
    }
  } catch {
    // Segue para 404
  }

  return NextResponse.json(
    { success: false, error: `CEP ${formatCep(digits)} não encontrado.` },
    { status: 404 }
  );
}
