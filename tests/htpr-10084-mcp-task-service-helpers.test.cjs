const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers/loadModule.cjs');
const { buildTaskListQuery } = loadModule('src/lib/mcp-server/lib/services/taskServiceHelpers.ts');

test('task list query preserves repeated filters and explicit false and zero values', () => {
  const input = { project_id: 15, section_id: 7, section: 'Ignored', assigned_to: [6, 985],
    priority: ['High', 'Low'], labels: ['bug', 3], has_due_date: false, has_comments: false,
    has_attachments: true, limit: 20, offset: 0, status: 'Normal', created_by: 6,
    search: 'a & b', sort_by: 'title', sort_order: 'asc' };
  const query = buildTaskListQuery(input);
  assert.deepEqual([...query], [
    ['project_id', '15'], ['section_id', '7'], ['assigned_to', '6'], ['assigned_to', '985'],
    ['priority', 'High'], ['priority', 'Low'], ['has_due_date', 'false'], ['status', 'Normal'],
    ['labels', 'bug'], ['labels', '3'], ['created_by', '6'], ['has_comments', 'false'],
    ['has_attachments', 'true'], ['search', 'a & b'], ['limit', '20'], ['offset', '0'],
    ['sort_by', 'title'], ['sort_order', 'asc'],
  ]);
  assert.equal(input.section, 'Ignored');
});

test('task list query handles scalar filters, timestamps, and shared list fields', () => {
  const date = '2026-01-01T00:00:00Z';
  for (const assigned_to of ['me', 'unassigned', 985]) {
    const query = buildTaskListQuery({ section: 'Ready', assigned_to, priority: 'High', labels: 3,
      due_date_before: date, due_date_after: date, updated_since: date, created_since: date,
      fields: ['id', 'title'], query: 'needle', cursor: 'next' });
    assert.deepEqual([...query], [['section', 'Ready'], ['assigned_to', String(assigned_to)],
      ['priority', 'High'], ['due_date_before', date], ['due_date_after', date], ['labels', '3'],
      ['updated_since', date], ['created_since', date], ['query', 'needle'], ['fields', 'id,title'], ['cursor', 'next']]);
  }
  assert.equal(buildTaskListQuery({}).toString(), '');
});
