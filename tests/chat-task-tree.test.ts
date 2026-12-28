import assert from "node:assert/strict";
import type { TaskId, UserId } from "@/lib/ids";


type Row = {
  id: number;
  parentTaskId: number | null;
  title: string;
  ticketNumber: string | null;
  uniqueIndex: number;
  status: "Normal" | "Archive" | "Deleted";
  accessible: boolean;
};

const USER_ID = 6 as UserId;

function row(
  id: number,
  parentTaskId: number | null,
  uniqueIndex: number,
  extra: Partial<Row> = {}
): Row {
  return {
    id,
    parentTaskId,
    title: `Task ${id}`,
    ticketNumber: `HTPR-${uniqueIndex}`,
    uniqueIndex,
    status: "Normal",
    accessible: true,
    ...extra,
  };
}

function pick(task: Row, select: Record<string, boolean>) {
  return Object.fromEntries(
    Object.keys(select)
      .filter((key) => select[key])
      .map((key) => [key, task[key as keyof Row]])
  );
}

function fakeDb(rows: Row[], expectedProjectWhere: unknown) {
  const calls = { findFirst: 0, findMany: 0, queryRaw: 0 };

  const matches = (task: Row, where: any) => {
    if (where.project !== undefined) {
      assert.deepEqual(where.project, expectedProjectWhere);
      if (!task.accessible) return false;
    }
    if (typeof where.id === "number" && task.id !== where.id) return false;
    if (where.id?.in && !where.id.in.includes(task.id)) return false;
    if (typeof where.parentTaskId === "number" && task.parentTaskId !== where.parentTaskId) {
      return false;
    }
    if (where.parentTaskId?.in && !where.parentTaskId.in.includes(task.parentTaskId)) {
      return false;
    }
    if (where.status?.not && task.status === where.status.not) return false;
    return true;
  };

  const db = {
    calls,
    task: {
      async findFirst({ where, select }: any) {
        calls.findFirst++;
        const task = rows.find((candidate) => matches(candidate, where));
        return task ? pick(task, select) : null;
      },
      async findMany({ where, select, orderBy }: any) {
        calls.findMany++;
        let result = rows.filter((candidate) => matches(candidate, where));
        if (orderBy?.uniqueIndex === "asc") {
          result = [...result].sort((a, b) => a.uniqueIndex - b.uniqueIndex);
        }
        return result.map((task) => pick(task, select));
      },
    },
    project: {
      async findMany({ where }: any) {
        calls.findMany++;
        assert.deepEqual(where, expectedProjectWhere);
        return [{ id: 15 }];
      },
    },
    async $queryRaw(sql: { text: string; values: unknown[] }) {
      calls.queryRaw++;
      if (sql.text.includes("bounds")) {
        const [rootId, maxDepth] = sql.values as [number, number | null];
        const result: Row[] = [];
        let level = [rootId];
        let hop = 0;
        while (level.length && (maxDepth === null || hop < maxDepth)) {
          const children = rows.filter((task) =>
            task.accessible && task.status !== "Deleted" && level.includes(task.parentTaskId!)
          );
          result.push(...children);
          level = children.map((task) => task.id);
          hop++;
        }
        return result.sort((a, b) => a.uniqueIndex - b.uniqueIndex);
      }
      const [anchorId, maxHops] = sql.values as [number, number];
      const byId = new Map(rows.map((task) => [task.id, task]));
      const chain: { id: number; parentTaskId: number | null }[] = [];
      const seen = new Set<number>();
      let current = byId.get(anchorId);
      while (current && chain.length < maxHops && !seen.has(current.id)) {
        seen.add(current.id);
        chain.push({ id: current.id, parentTaskId: current.parentTaskId });
        current =
          current.parentTaskId == null ? undefined : byId.get(current.parentTaskId);
      }
      return chain;
    },
  };
  return db;
}

function chainRows(length: number) {
  return Array.from({ length }, (_, index) =>
    row(index + 1, index === 0 ? null : index, index + 1)
  );
}

async function main() {
  process.env.DATABASE_URL = "postgresql://unused:unused@localhost:5432/unused";

  const [{ buildTaskTree, findRootTaskIdForTree, MAX_TREE_ANCESTOR_HOPS }, { getProjectWhere }] =
    await Promise.all([
      import("@/lib/aiChat/taskTree"),
      import("@/utils/controllers/projects/getAllIncludes"),
    ]);
  const projectWhere = getProjectWhere(USER_ID);

  const treeRows: Row[] = [
    row(3, 1, 30),
    row(1, null, 10),
    row(31, 3, 305),
    row(21, 2, 202),
    row(2, 1, 20),
    row(32, 3, 301),
    row(22, 2, 201),
    row(4, 1, 15, { status: "Deleted" }),
    row(41, 4, 401),
    row(5, 1, 16, { accessible: false }),
    row(51, 5, 501),
    row(6, 1, 25, { status: "Archive", ticketNumber: null }),
    row(211, 21, 2101),
  ];

  {
    const db = fakeDb(treeRows, projectWhere);
    const tree = await buildTaskTree(1 as TaskId, USER_ID, undefined, db as any);
    assert.deepEqual(tree, {
      id: 1,
      task_id: 1,
      title: "Task 1",
      ticketNumber: "HTPR-10",
      uniqueIndex: 10,
      children: [
        {
          id: 2,
          task_id: 2,
          title: "Task 2",
          ticketNumber: "HTPR-20",
          uniqueIndex: 20,
          children: [
            { id: 22, task_id: 22, title: "Task 22", ticketNumber: "HTPR-201", uniqueIndex: 201, children: [] },
            {
              id: 21,
              task_id: 21,
              title: "Task 21",
              ticketNumber: "HTPR-202",
              uniqueIndex: 202,
              children: [
                { id: 211, task_id: 211, title: "Task 211", ticketNumber: "HTPR-2101", uniqueIndex: 2101, children: [] },
              ],
            },
          ],
        },
        { id: 6, task_id: 6, title: "Task 6", uniqueIndex: 25, children: [] },
        {
          id: 3,
          task_id: 3,
          title: "Task 3",
          ticketNumber: "HTPR-30",
          uniqueIndex: 30,
          children: [
            { id: 32, task_id: 32, title: "Task 32", ticketNumber: "HTPR-301", uniqueIndex: 301, children: [] },
            { id: 31, task_id: 31, title: "Task 31", ticketNumber: "HTPR-305", uniqueIndex: 305, children: [] },
          ],
        },
      ],
    });
    assert.deepEqual(Object.keys(tree), ["id", "task_id", "title", "ticketNumber", "uniqueIndex", "children"]);
    assert.deepEqual(db.calls, { findFirst: 1, findMany: 0, queryRaw: 1 });
  }

  {
    const db = fakeDb(treeRows, projectWhere);
    const tree = await buildTaskTree(1 as TaskId, USER_ID, 0, db as any);
    assert.equal("children" in tree, false, "depth 0 returns the root without a children key");
    assert.deepEqual(db.calls, { findFirst: 1, findMany: 0, queryRaw: 0 });
  }

  {
    const db = fakeDb(treeRows, projectWhere);
    const tree = await buildTaskTree(1 as TaskId, USER_ID, 1, db as any);
    assert.deepEqual(tree.children?.map((child) => child.id), [2, 6, 3]);
    for (const child of tree.children ?? []) {
      assert.equal("children" in child, false, "nodes at the depth limit have no children key");
    }
    assert.deepEqual(db.calls, { findFirst: 1, findMany: 1, queryRaw: 0 });
  }

  {
    const db = fakeDb([row(1, null, 10, { accessible: false })], projectWhere);
    await assert.rejects(buildTaskTree(1 as TaskId, USER_ID, undefined, db as any), /Task not found in tree build/);
  }

  {
    const rows: Row[] = [row(1, null, 1)];
    let nextId = 2;
    const addChildren = (parentIds: number[], perParent: number) => {
      const ids: number[] = [];
      for (const parentId of parentIds) {
        for (let index = 0; index < perParent; index++) {
          rows.push(row(nextId, parentId, nextId));
          ids.push(nextId++);
        }
      }
      return ids;
    };
    const level1 = addChildren([1], 7);
    const level2 = addChildren(level1, 3);
    addChildren(level2, 1);
    assert.equal(rows.length, 50);
    const db = fakeDb(rows, projectWhere);
    await buildTaskTree(1 as TaskId, USER_ID, undefined, db as any);
    assert.equal(db.calls.findFirst + db.calls.findMany + db.calls.queryRaw, 2, "50-node tree loads in 2 queries");
  }

  {
    const db = fakeDb(chainRows(11), projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(11 as TaskId, USER_ID, db as any), { rootId: 1 });
    assert.deepEqual(db.calls, { findFirst: 0, findMany: 1, queryRaw: 1 }, "10 hops load in 2 queries");
  }

  {
    const db = fakeDb([row(1, null, 1)], projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(1 as TaskId, USER_ID, db as any), { rootId: 1 });
  }

  {
    const db = fakeDb([], projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(99 as TaskId, USER_ID, db as any), {
      error: "Task not found or access denied",
    });
    assert.deepEqual(db.calls, { findFirst: 0, findMany: 0, queryRaw: 1 });
  }

  {
    const db = fakeDb([row(1, 1, 1)], projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(1 as TaskId, USER_ID, db as any), {
      error: "Invalid parent chain (cycle detected)",
    });
  }

  {
    const db = fakeDb([row(3, 1, 3), row(1, 2, 1), row(2, 1, 2)], projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(3 as TaskId, USER_ID, db as any), {
      error: "Invalid parent chain (cycle detected)",
    });
  }

  {
    const db = fakeDb([row(3, 1, 3), row(1, 2, 1, { accessible: false }), row(2, 1, 2)], projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(3 as TaskId, USER_ID, db as any), {
      error: "Task not found or access denied",
    });
  }

  {
    const rows = chainRows(5);
    rows[1] = { ...rows[1], accessible: false };
    const db = fakeDb(rows, projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(5 as TaskId, USER_ID, db as any), {
      error: "Task not found or access denied",
    });
  }

  {
    const db = fakeDb([row(2, 1, 2)], projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(2 as TaskId, USER_ID, db as any), {
      error: "Task not found or access denied",
    });
  }

  {
    const db = fakeDb(chainRows(MAX_TREE_ANCESTOR_HOPS), projectWhere);
    assert.deepEqual(await findRootTaskIdForTree(MAX_TREE_ANCESTOR_HOPS as TaskId, USER_ID, db as any), {
      rootId: 1,
    });
  }

  {
    const db = fakeDb(chainRows(MAX_TREE_ANCESTOR_HOPS + 1), projectWhere);
    assert.deepEqual(
      await findRootTaskIdForTree(MAX_TREE_ANCESTOR_HOPS + 1 as TaskId, USER_ID, db as any),
      { error: "Parent chain exceeds maximum depth" }
    );
  }

  console.log("chat task tree tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
