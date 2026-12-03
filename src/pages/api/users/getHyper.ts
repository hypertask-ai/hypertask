import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { NextApiHandler } from "next";
import { getHyperUser } from "@/utils/controllers/users/getHyper";

const handler: NextApiHandler = async (req, res) => {
  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
    const dedupe = !!session && await isFeatureEnabled(HTPR_9921_DEDUPE_API_STORMS_FLAG, session.userId);
    const user = await getHyperUser(dedupe);
    if (!user) {
      return res.status(400).json({ message: "Unable to find HyperAI from DB" });
    }
    if (dedupe) res.setHeader("Cache-Control", "private, max-age=300");
    return res.status(200).json(user);
  } catch (error) {
    console.log(error);
    return res.status(400).json({ message: "Unable to find HyperAI from DB" });
  }
};

export default handler;
