import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  resolveAccountShopeeConfig,
} from "@/lib/services/marketplaceIntegrations";
import { shopeeShopGet } from "@/lib/integrations/shopee/oauth";
import { detectFreightIntent } from "@/lib/perguntas/cep-and-freight";
import type { ShopeeConversationDto } from "@/lib/perguntas/perguntas-client";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  try {
    const scope = { userId: auth.userId, organizationId: auth.organizationId };
    const allIntegrations = await getMarketplaceIntegrations(scope);
    const shopeeAccounts = allIntegrations.filter((a) => a.platform === "shopee");

    if (shopeeAccounts.length === 0) {
      return NextResponse.json({
        success: true,
        chatApiAvailable: false,
        statusMessage:
          "Nenhuma loja Shopee conectada ainda. Conecte sua loja em Configurações & APIs ou utilize o gerador de cotação de frete por CEP abaixo.",
        accounts: [],
        conversations: [],
      });
    }

    const conversations: ShopeeConversationDto[] = [];
    let chatApiAvailable = false;
    let lastErrorReason = "";

    for (const acc of shopeeAccounts) {
      if (!acc.is_active) continue;
      try {
        const token = await getActiveMarketplaceToken("shopee", scope, acc.seller_id);
        const cfg = resolveAccountShopeeConfig(acc.metadata);
        if (!token || !cfg) {
          lastErrorReason = "Token ou credenciais Shopee indisponíveis.";
          continue;
        }

        const res = await shopeeShopGet<any>({
          config: cfg,
          accessToken: token,
          shopId: acc.seller_id,
          apiPath: "/api/v2/sellerchat/get_conversation_list",
          query: {
            direction: "latest",
            type: "unread",
            page_size: 25,
          },
        });

        if (!res.ok) {
          lastErrorReason = res.message || res.errorCode || `HTTP ${res.status}`;
          continue;
        }

        const rawList = Array.isArray(res.data?.response?.conversations)
          ? res.data.response.conversations
          : [];
        chatApiAvailable = true;

        for (const c of rawList) {
          const msgText = String(c?.latest_message_content?.text || "").trim();
          conversations.push({
            conversationId: String(c.conversation_id || ""),
            shopId: acc.seller_id,
            storeName: acc.account_name,
            buyerName: String(c.to_name || "Comprador Shopee"),
            lastMessageText: msgText,
            lastMessageAt: c.last_message_timestamp
              ? new Date(Number(c.last_message_timestamp) / 1000000).toISOString()
              : null,
            unreadCount: Number(c.unread_count || 0),
            freightIntent: detectFreightIntent(msgText),
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastErrorReason = msg;
      }
    }

    const statusMessage = chatApiAvailable
      ? `Chat API V2 Shopee conectada (${conversations.length} conversa(s) não lida(s)).`
      : `A API de Chat da Shopee (v2.sellerchat) exige liberação de escopo Seller Chat no Shopee Open Platform${
          lastErrorReason ? ` (${lastErrorReason})` : ""
        }. Enquanto isso, você pode usar o gerador de cotação por CEP e respostas rápidas abaixo para colar no Chat da Central do Vendedor Shopee.`;

    return NextResponse.json({
      success: true,
      chatApiAvailable,
      statusMessage,
      accounts: shopeeAccounts.map((a) => ({
        id: a.id,
        sellerId: a.seller_id,
        accountName: a.account_name,
        status: a.status,
      })),
      conversations,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Erro ao consultar atendimento Shopee.";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
