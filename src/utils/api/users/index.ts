import { postJsonWithResponse } from "@/lib/httpClient";
import globalConstants from "@/lib/constants";
import { IUser } from "@/models/model";
import { httpClient, type ApiResponse } from "@/lib/api/httpClient";

export const addDevice = async (fcmToken: string) => {
  const response = await postJsonWithResponse(`/api/users/addDevice`, { fcmToken: fcmToken });
  return response.data

}

type TReqPayload = {
  email: string | null;
  user: {
    photoURL: string | null;
    displayName: string | null;
    email: string | null;
    uid: string;
  };
  shouldSkipInteractive?: boolean;
}

type TRes = {
  message: string;
  user: IUser;
  isNewUser: boolean;
}

export const USER_API_CONTROLLER = {
  getorUpdateUser: async (payload: TReqPayload): Promise<ApiResponse<TRes>> => {
    return httpClient.post<TRes>(globalConstants.GetORUpdateUserAPIRoute, payload);
  },
}