"use client";

import { useState } from "react";
import axios from "axios";
import { useQuery } from "@tanstack/react-query";
import { useSettingsTeam } from "./useSettingsTeam";

interface TaskTemplate {
  id: number;
  name: string;
  title: string;
  descriptionHtml: string;
  updatedAt: string;
}

const BoardTaskTemplatesSection = () => {
  const { project } = useSettingsTeam();
  const [editing, setEditing] = useState<(TaskTemplate & { text: string; projectId: number }) | null>(null);
  const queryKey = ["task-templates", project?.id];
  const { data, isLoading, isError } = useQuery({
    queryKey,
    enabled: false,
    queryFn: async () => (await axios.get<{ templates: TaskTemplate[] }>("/api/task-templates", {
      params: { projectId: project!.id },
    })).data,
  });

  if (!project) return null;


  return null;
};

export default BoardTaskTemplatesSection;
