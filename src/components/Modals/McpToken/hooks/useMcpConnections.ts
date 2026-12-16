"use client"

import { useState, useEffect } from "react"
import toast from "react-hot-toast"
import { notifyError } from "@/lib/errors/userError"
import type { Connection } from "../types"

export function useMcpConnections() {
  const [connections, setConnections] = useState<Connection[]>([])
  const [isLoadingConnections, setIsLoadingConnections] = useState(false)
  const [revokingClientId, setRevokingClientId] = useState<string | null>(null)
  const [removingClientId, setRemovingClientId] = useState<string | null>(null)
  const [isRevokingAll, setIsRevokingAll] = useState(false)

  const fetchConnections = async () => {
    try {
      setIsLoadingConnections(true)
      const response = await fetch("/api/connections/list")
      const data = await response.json()
      if (data.success) {
        setConnections(data.connections)
      }
    } catch (error) {
      console.error("Error fetching connections:", error)
    } finally {
      setIsLoadingConnections(false)
    }
  }

  useEffect(() => {
    fetchConnections()
  }, [])

  const handleRevoke = async (clientId: string) => {
    if (
      !confirm(
        "Are you sure you want to disconnect this AI tool? You will need to re-authenticate to reconnect."
      )
    )
      return
    try {
      setRevokingClientId(clientId)
      const response = await fetch("/api/connections/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId }),
      })
      const data = await response.json()
      if (data.success) {
        toast.success("Connection revoked successfully")
        fetchConnections()
      } else {
        notifyError(new Error(data.error || "Failed to revoke connection"), { action: "revoke-mcp-connection", fallback: "Failed to revoke connection", status: response.status })
      }
    } catch (error) {
      console.error("Error revoking connection:", error)
      notifyError(error, { action: "revoke-mcp-connection", fallback: "Failed to revoke connection" })
    } finally {
      setRevokingClientId(null)
    }
  }

  const handleRemove = async (clientId: string) => {
    try {
      setRemovingClientId(clientId)
      const response = await fetch(
        `/api/connections/${encodeURIComponent(clientId)}`,
        { method: "DELETE" }
      )
      const data = await response.json()
      if (!response.ok || !data.success) {
        notifyError(new Error(data.error || "Failed to remove client"), { action: "remove-mcp-client", fallback: "Failed to remove client", status: response.status })
        return false
      }

      setConnections((current) =>
        current.filter((connection) => connection.client_id !== clientId)
      )
      toast.success("Client removed")
      return true
    } catch (error) {
      console.error("Error removing OAuth client:", error)
      notifyError(error, { action: "remove-mcp-client", fallback: "Failed to remove client" })
      return false
    } finally {
      setRemovingClientId(null)
    }
  }

  const revokePageMcpToken = async (onSuccess?: () => void) => {
    try {
      setIsRevokingAll(true)
      const response = await fetch("/api/connections/revoke-all", {
        method: "POST",
      })
      const data = await response.json()
      if (response.ok && data.success) {
        toast.success(
          "All clients disconnected successfully. Your bearer token has been revoked."
        )
        onSuccess?.()
        await fetchConnections()
        return true
      }
      notifyError(new Error(data.error || "Failed to revoke connections"), { action: "revoke-all-mcp-connections", fallback: "Failed to revoke connections", status: response.status })
      return false
    } catch (error) {
      console.error("Error revoking all connections:", error)
      notifyError(error, { action: "revoke-all-mcp-connections", fallback: "Failed to revoke connections" })
      return false
    } finally {
      setIsRevokingAll(false)
    }
  }

  const handleRevokeAll = async (onSuccess?: () => void) => {
    if (
      !confirm(
        "Are you sure you want to disconnect all clients? This will revoke your bearer token and disconnect all MCP clients (Claude Desktop, Cursor, etc.). You will need to generate a new token to reconnect."
      )
    )
      return
    await revokePageMcpToken(onSuccess)
  }

  return {
    connections,
    isLoadingConnections,
    revokingClientId,
    removingClientId,
    isRevokingAll,
    handleRevoke,
    handleRemove,
    handleRevokeAll,
    revokePageMcpToken,
    fetchConnections,
  }
}
