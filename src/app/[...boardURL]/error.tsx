"use client";
import Unauthorized from "../unauthorized/page";
import { useChunkLoadRecovery } from "@/hooks/useChunkLoadRecovery";

export default function ErrorScreen({ error }: { error: Error & { digest?: string } }) {
    useChunkLoadRecovery(error);
    return <Unauthorized />;
}
