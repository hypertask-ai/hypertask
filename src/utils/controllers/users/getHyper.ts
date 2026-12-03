import prisma from "@/lib/prisma";

const readHyperUser = async (id: number) => prisma.user.findFirst({
  where: { id },
  select: { id: true, displayName: true, photoURL: true, email: true },
});
let cached: { id: number; expiresAt: number; value: ReturnType<typeof readHyperUser> } | undefined;

export const getHyperUser = (cacheEnabled = true) => {
  const id = parseInt(process.env.NEXT_PUBLIC_HYPERAI_ID || "332", 10);
  if (!cacheEnabled) return prisma.user.findFirst({ where: { id } });
  if (cached?.id === id && cached.expiresAt > Date.now()) return cached.value;
  const value = readHyperUser(id).then(user => {
    if (!user && cached?.value === value) cached = undefined;
    return user;
  }).catch(error => {
    if (cached?.value === value) cached = undefined;
    throw error;
  });
  cached = { id, expiresAt: Date.now() + 5 * 60 * 1000, value };
  return value;
};
