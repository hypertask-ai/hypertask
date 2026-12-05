import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import changeScrollSetting from "@/utils/controllers/scrollSetting/changeScrollSetting";
import { getSessionUser } from "@/lib/auth/getSessionUser";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse
) => {
  if (req.method === "POST") {
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = session.userId;
    try {
      const { setting } = req.body;
      const response = await changeScrollSetting(userId, setting);
      return res.status(200).json(response);
    } catch (error) {
      console.error("[users/scrollSettings/changeScrollSetting] request failed");
      return res.status(400).json({ message: JSON.stringify(error) });
    }
  } else {
    res.status(405).json({ message: "Method not allowed" });
  }
};

export default handler;
