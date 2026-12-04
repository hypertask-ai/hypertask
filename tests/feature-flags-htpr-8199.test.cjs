const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { loadModule } = require('./helpers/loadModule.cjs');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('follow notes name why the follow did nothing', () => {
  const { followNote } = loadModule('src/lib/followers/followNote.ts');
  assert.equal(followNote('Task owner cannot be added as follower.'), 'You own this task, so you already get its updates');
  assert.equal(followNote('User/Agent exists as an assignee.'), "You already get this task's updates as an assignee");
  assert.equal(followNote('User/Agent is already a follower.'), 'You already follow this task');
  assert.equal(followNote({ message: 'User does not belong in this board.' }), 'Could not follow this task');
  assert.equal(followNote(undefined), 'Could not follow this task');
});

test('both follow surfaces always name the reason', () => {
  for (const file of [
    'src/hooks/General/useFollowerKanban.ts',
    'src/hooks/MultiPages/Tasks/useFollowersPost.ts',
  ]) {
    const source = read(file);
    assert.doesNotMatch(source, /useFlag\(/, `${file} must not gate the note`);
    assert.match(source, /toast\(followNote\(/, `${file} must name the reason`);
  }
  const boardHook = read('src/hooks/General/useFollowerKanban.ts');
  assert.match(boardHook, /queryClient\.fetchQuery\(\{\n {6}queryKey: \["followersFor:", taskId\]/);
  assert.doesNotMatch(boardHook, /queryClient\.getQueryData\(\["followersFor:"/);
  assert.match(boardHook, /\n {4}if \(!matchedObject\) \{\n {6}toast\("You do not follow this task"\);/);

  const ownerCase = read('src/hooks/MultiPages/Tasks/useFollowersPost.ts');
  assert.doesNotMatch(ownerCase, /followsWithNote/);
  assert.match(ownerCase, /if \(response\.status === 200\) \{[\s\S]*?toast\("Added as follower"\);/);
});
