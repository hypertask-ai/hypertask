import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { postJson } from "@/lib/httpClient";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import {
  USER_PREFERENCES_QUERY_KEY,
  useGetUserPreferences,
  type IUserPreferences,
} from "@/hooks/General/useGetUserPreferences";
import { setCachedSnippets, type ISnippet } from "@/lib/snippets";

interface ISaveSnippet {
  editingId: string | null;
  title: string;
  content: string;
  isEmpty: boolean;
}

const useSnippetManager = () => {
  const queryClient = useQueryClient();
  const { data: preferences } = useGetUserPreferences();
  const snippets = preferences.snippets ?? [];

  useEffect(() => setCachedSnippets(snippets), [snippets]);

  const savePreferences = useMutation({
    mutationFn: async (nextSnippets: ISnippet[]) => {
      const settings = await postJson("/api/users/preferences", {
        snippets: nextSnippets,
      });
      return settings.settings as IUserPreferences;
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(USER_PREFERENCES_QUERY_KEY, settings);
      setCachedSnippets(settings.snippets ?? []);
    },
  });

  const saveSnippet = async ({
    editingId,
    title,
    content,
    isEmpty,
  }: ISaveSnippet) => {
    const snippetTitle = title.trim();
    if (!snippetTitle) {
      notifyError(new Error("Snippet title is required"), { action: "validate-snippet-title", fallback: "Snippet title is required", bucket: "user" });
      return null;
    }
    if (isEmpty) {
      notifyError(new Error("Snippet content is required"), { action: "validate-snippet-content", fallback: "Snippet content is required", bucket: "user" });
      return null;
    }

    const existing = snippets.find((snippet) => snippet.id === editingId);
    const snippet: ISnippet = {
      id: existing?.id ?? crypto.randomUUID(),
      title: snippetTitle,
      content,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    const nextSnippets = existing
      ? snippets.map((item) => (item.id === existing.id ? snippet : item))
      : [...snippets, snippet];

    try {
      await savePreferences.mutateAsync(nextSnippets);
      toast.success(existing ? "Snippet updated" : "Snippet created");
      return snippet;
    } catch (error) {
      notifyError(error, { action: "save-snippet", fallback: "Failed to save snippet" });
      return null;
    }
  };

  const deleteSnippet = async (snippet: ISnippet) => {
    try {
      await savePreferences.mutateAsync(
        snippets.filter((item) => item.id !== snippet.id),
      );
      toast.success("Snippet deleted");
      return true;
    } catch (error) {
      notifyError(error, { action: "delete-snippet", fallback: "Failed to delete snippet" });
      return false;
    }
  };

  return {
    snippets,
    saveSnippet,
    deleteSnippet,
    isPending: savePreferences.isPending,
  };
};

export default useSnippetManager;
