import { prisma } from "../db";

export async function exportBackup() {
  const [servers, users, links] = await prisma.$transaction([
    prisma.server.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.user.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.userServerLink.findMany(),
  ]);
  return {
    format: "vpn-center-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: { servers, users, links },
  };
}
