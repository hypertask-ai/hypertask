import type { ProjectId } from "@/lib/ids"

export interface CreateSectionBody {
  project_id: number
  title: string
  after_section_id?: number
}

export interface CreateSectionResponse {
  id: number
  section_title: string
  projectId: ProjectId | number
  visibility: boolean
  deleted: boolean
  ranking: string
}
