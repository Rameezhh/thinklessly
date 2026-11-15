import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL ?? "rameezhh47@gmail.com").trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "Pak!114477@";
const ADMIN_NAME = (process.env.ADMIN_NAME ?? "Rameez").trim();
const ADMIN_TEAM = (process.env.ADMIN_TEAM ?? "Rameez HQ").trim();

const DEMO_EMAIL = "demo@local.test";
const DEMO_TEAM = "Demo team";

async function removeDemoData(): Promise<void> {
  const demoUser = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
  if (demoUser) {
    await prisma.user.delete({ where: { id: demoUser.id } });
  }
  const demoTenant = await prisma.team.findFirst({ where: { name: DEMO_TEAM } });
  if (demoTenant) {
    await prisma.team.delete({ where: { id: demoTenant.id } });
  }
}

async function upsertAdmin(): Promise<void> {
  if (ADMIN_PASSWORD.length < 8) {
    throw new Error("ADMIN_PASSWORD must be at least 8 characters.");
  }

  const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  const existing = await prisma.user.findUnique({ where: { email: ADMIN_EMAIL } });

  const user = existing
    ? await prisma.user.update({
        where: { id: existing.id },
        data: { isAdmin: true, isSuspended: false, name: ADMIN_NAME },
      })
    : await prisma.user.create({
        data: {
          email: ADMIN_EMAIL,
          passwordHash,
          name: ADMIN_NAME,
          isAdmin: true,
        },
      });

  const membership = await prisma.membership.findFirst({
    where: { userId: user.id },
    include: { team: true },
  });

  if (membership) {
    await prisma.team.update({
      where: { id: membership.teamId },
      data: { status: "ACTIVE" },
    });
    return;
  }

  const team = await prisma.team.create({
    data: {
      name: ADMIN_TEAM,
      plan: "ADMIN",
      status: "ACTIVE",
    },
  });
  await prisma.membership.create({
    data: { userId: user.id, teamId: team.id, role: "OWNER" },
  });
}

async function main() {
  await removeDemoData();
  await upsertAdmin();
  console.log(`Admin ready: ${ADMIN_EMAIL} (password from ADMIN_PASSWORD).`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
