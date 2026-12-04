import {
  addRelationsToTaskRoute,
  removeRelationFromTaskRoute,
} from "@/lib/constants/APIRouteConstants";
import { postJsonWithResponse } from "@/lib/httpClient";

export type TaskRelationType =
  | "RelatedTo"
  | "BlockedBy"
  | "BlockedTo"
  | "Duplicate";

export const useTaskRelations = () => {
  const removeRelation = async (relationId: number) => {
    const response = await postJsonWithResponse(removeRelationFromTaskRoute, {
      relationId,
    });

    if (response.status === 200) {
      return response;
    } else return undefined;
  };

  const addRelations = async (
    relations: any,
    relationType?: TaskRelationType
  ) => {
    const relationsWithTypes = relationType
      ? {
          ...relations,
          relatedTasks: relations.relatedTasks?.map((related: any) => ({
            ...related,
            relationType: related.relationType ?? relationType,
          })),
        }
      : relations;
    const response = await postJsonWithResponse(addRelationsToTaskRoute, {
      relations: relationsWithTypes,
    });
    if (response.status === 200) {
      return response;
    } else return undefined;
  };

  return { removeRelation, addRelations };
};
