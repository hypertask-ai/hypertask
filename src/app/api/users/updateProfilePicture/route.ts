import { NextResponse } from "next/server";
import { z } from "zod";
import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";

export const runtime = "nodejs";

const profileBodySchema = z.object({
  url: z.string().nullish(),
  displayName: z.string().nullish(),
});

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const userId = session.userId;
    const { url, displayName } = profileBodySchema.parse(await request.json());

    const userPicture = await prisma.userPicture.update({
      where: {
        userId,
      },
      data: {
        photoSet: url ? true : false,
        nameSet: displayName ? true : false,
      },
    });

    const updateData: { photoURL?: string; displayName?: string } = {};
    
    if (url !== undefined) {
      updateData.photoURL = url ?? userPicture?.basePhotoURL ?? "";
    }
    
    if (displayName !== undefined) {
      updateData.displayName = displayName ?? userPicture?.displayName ?? "";
    }

    const updateUser = await prisma.user.update({
      where: {
        id: userId,
      },
      data: updateData,
      relationLoadStrategy: "join",
      include: {
        UserSetting: true,
        userPicture: true,
      },
    });

    return NextResponse.json({ updateUser });
  } catch (error) {
    console.log("🚀 ~ error:", error);
    return NextResponse.json({ message: JSON.stringify(error) }, { status: 400 });
  }
}

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
