import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SUGGESTION_LIMIT,
  filterNewFolderMarkdownFiles,
  filterVaultSuggestions,
  isVaultPathOccupied,
  resolveUniqueNoteFilename,
} from '../src/utils/vaultHelpers.ts';

test('filterVaultSuggestions caps results at 10 items, preserves order, and exits early', () => {
  let visitedCount = 0;
  const files = Array.from({ length: 100 }, (_, i) => ({
    path: `notes/note-${i}.md`,
    get basename() {
      visitedCount++;
      return `Note ${i}`;
    },
  }));

  const results = filterVaultSuggestions(files, 'note', new Set());

  assert.equal(results.length, DEFAULT_SUGGESTION_LIMIT);
  assert.deepEqual(
    results.map((file) => file.path),
    Array.from({ length: 10 }, (_, i) => `notes/note-${i}.md`)
  );
  assert.equal(visitedCount, 10);
});

test('filterVaultSuggestions excludes active sources and matches case-insensitively', () => {
  const files = [
    { path: 'a.md', basename: 'Project Alpha' },
    { path: 'b.md', basename: 'project beta' },
    { path: 'c.md', basename: 'PROJECT GAMMA' },
    { path: 'd.md', basename: 'Unrelated' },
  ];
  const activeSourcePaths = new Set(['a.md']);

  const results = filterVaultSuggestions(files, 'PrOjEcT', activeSourcePaths);

  assert.deepEqual(
    results.map((file) => file.path),
    ['b.md', 'c.md']
  );
});

test('filterVaultSuggestions returns empty array for empty query', () => {
  const files = [{ path: 'a.md', basename: 'Alpha' }];
  assert.deepEqual(filterVaultSuggestions(files, '', new Set()), []);
});

test('filterNewFolderMarkdownFiles deduplicates active sources and filters non-markdown/non-file entries', () => {
  interface FakeAbstract {
    kind: 'file' | 'folder';
    path: string;
    extension?: string;
  }
  interface FakeFile extends FakeAbstract {
    kind: 'file';
    extension: string;
  }

  const children: FakeAbstract[] = [
    { kind: 'file', path: 'folder/already-active.md', extension: 'md' },
    { kind: 'file', path: 'folder/new-note-1.md', extension: 'md' },
    { kind: 'file', path: 'folder/diagram.png', extension: 'png' },
    { kind: 'folder', path: 'folder/subfolder' },
    { kind: 'file', path: 'folder/new-note-2.md', extension: 'md' },
  ];
  const activeSourcePaths = new Set(['folder/already-active.md']);

  const result = filterNewFolderMarkdownFiles(
    children,
    activeSourcePaths,
    (child): child is FakeFile => child.kind === 'file'
  );

  assert.deepEqual(
    result.map((file) => file.path),
    ['folder/new-note-1.md', 'folder/new-note-2.md']
  );
});

test('resolveUniqueNoteFilename returns base filename when unoccupied and increments on collisions', () => {
  const title = 'NotebookLM - Summary (12-22-2026)';

  assert.equal(
    resolveUniqueNoteFilename(title, () => false),
    `${title}.md`
  );

  const occupied = new Set([
    `${title}.md`,
    `${title} (1).md`,
    `${title} (2).md`,
  ]);

  assert.equal(
    resolveUniqueNoteFilename(title, (path) => occupied.has(path)),
    `${title} (3).md`
  );
});

test('isVaultPathOccupied normalizes paths, treats any non-null entry as occupied, and handles errors', () => {
  const lookups: string[] = [];
  const entries = new Map<string, unknown>([
    ['Notes/NotebookLM - Summary.md', { type: 'file' }],
    ['Notes/FolderCollision.md', { type: 'folder' }],
  ]);

  const vault = {
    getAbstractFileByPath(path: string) {
      lookups.push(path);
      return entries.get(path) ?? null;
    },
  };

  const normalize = (p: string) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

  assert.equal(isVaultPathOccupied(vault, '/Notes\\NotebookLM - Summary.md', normalize), true);
  assert.equal(isVaultPathOccupied(vault, 'Notes/FolderCollision.md', normalize), true);
  assert.equal(isVaultPathOccupied(vault, 'Notes/Free.md', normalize), false);
  assert.deepEqual(lookups, [
    'Notes/NotebookLM - Summary.md',
    'Notes/FolderCollision.md',
    'Notes/Free.md',
  ]);

  const throwingVault = {
    getAbstractFileByPath() {
      throw new Error('vault unavailable');
    },
  };
  assert.equal(isVaultPathOccupied(throwingVault, 'any.md', normalize), false);
});
