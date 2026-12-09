import { IProject } from "@/models/model";
import { boardSearchAtom } from "@/store";
import React from "react";
import { Search, X } from "lucide-react";

import { useRecoilState } from "@/lib/state";

interface ISearchFilter {
  project: IProject;
  toggleFilter: (val: boolean) => void;
}

const SearchFilter = ({ project, toggleFilter }: ISearchFilter) => {
  const [boardSearch, setBoardSearch] = useRecoilState(boardSearchAtom);
  const keyword = boardSearch.projectId === project.id ? boardSearch.keyword : "";

  const onChangeCallback = (e: any) => {
    setBoardSearch((s) => ({
      ...s,
      open: true,
      keyword: e.target.value,
      projectId: project.id,
    }));
  };

  const dismissSearch = () => {
    setBoardSearch({ open: false, keyword: "", projectId: null });
    toggleFilter(false);
  };

  return (
    <div
      className="flex gap-2 bg-inherit outline-none p-2 font-normal text-meta
    text-header-text rounded border-thin border-header-text items-center justify-center"
    >
      <Search size={14}  strokeWidth={1.75}/>
      <input
        className="rounded-sm bg-transparent text-white-black outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary"
        onChange={onChangeCallback}
        id="search-tasks-filter-input"
        value={keyword}
        placeholder={`Find in view...`}
        onKeyDown={(e: any) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.target.blur();
            dismissSearch();
          }
        }}
      />

      <button
        type="button"
        aria-label="Close search"
        className="rounded-sm text-white-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary"
        onClick={dismissSearch}
      >
        <X size={16} strokeWidth={1.75} />
      </button>
    </div>
  );
};

export default SearchFilter;
