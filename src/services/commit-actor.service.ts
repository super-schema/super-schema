import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { CommitActor } from "@/lib/gitops/actor-trailers";

/** The person a commit is made for: their linked GitHub login (when any) and account email. `null` when there is no such user. */
export async function resolveCommitActor(db: PrismaClient | Prisma.TransactionClient, userId: string | null | undefined): Promise<CommitActor | null> {
  if (!userId) return null;
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) return null;
  const link = await db.gitUserLink.findUnique({ where: { userId }, select: { login: true } });
  const actor: CommitActor = {};
  if (link?.login) actor.login = link.login;
  if (user.email) actor.email = user.email;
  return actor;
}
