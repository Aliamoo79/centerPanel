import { prisma } from "../db";
import { GLOBAL_CREDIT_ACCOUNT_ID } from "./credits";

export async function exportBackup() {
  const [servers, users, links, creditAccount] = await prisma.$transaction([
    prisma.server.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.user.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.userServerLink.findMany(),
    prisma.creditAccount.findUnique({
      where: { id: GLOBAL_CREDIT_ACCOUNT_ID },
      select: { balance: true },
    }),
  ]);
  return {
    format: "vpn-center-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: { servers, users, links, creditBalance: creditAccount?.balance ?? 0 },
  };
}
