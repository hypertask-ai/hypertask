import { getSessionUser } from "@/lib/auth/getSessionUser";
import { NextApiHandler } from "next";
import { getHyperUser } from "@/utils/controllers/users/getHyper";

const handler: NextApiHandler = async (req, res) => {
  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const [, user] = await Promise.all([
      getSessionUser(new Headers(req.headers as Record<string, string>)),
      getHyperUser(true),
    ]);
    if (!user) {
      return res.status(400).json({ message: "Unable to find HyperAI from DB" });
    }
    res.setHeader("Cache-Control", "private, max-age=300");
    return res.status(200).json(user);
  } catch (error) {
    console.error("[users/getHyper] request failed");
    return res.status(400).json({ message: "Unable to find HyperAI from DB" });
  }
};

export default handler;
