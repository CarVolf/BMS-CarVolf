import { proxyToApi } from "@/server/api-proxy";

async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyToApi(request, (await params).path.join("/"), {
    origin: process.env.CUSTOMER_API_ORIGIN,
    webKey: process.env.CUSTOMER_WEB_KEY,
    trustedIp: process.env.VERCEL === "1",
  });
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
