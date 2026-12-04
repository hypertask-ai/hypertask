"use client";
import { useAuth } from "@/hooks/General/useAuth";
import { useEffect } from "react";
import { setClientCookie } from "@/lib/clientCookies";
import LoginComponent from "../login/LoginComponent";

interface IProps {
  inviteKey: string;
  projectInvited?: string;
  project?: string;
}

const InviteComp = (props: IProps) => {
  useEffect(() => {
    if (props.project) {
      setClientCookie("project", props.project, {
        maxAge: 60 * 24 * 7,
        path: "/",
      });
    }
    if (props.projectInvited) {
      setClientCookie("projectInvite", props.projectInvited, {
        maxAge: 60 * 24 * 7,
        path: "/",
      });
    }
    setClientCookie("inviteKey", props.inviteKey, {
      maxAge: 60 * 24 * 7,
      path: "/",
    });
  }, []);

  return (
    <LoginComponent invite={true} />
  );
};

export default InviteComp;