export interface VaultSuggestionCandidate {
  path: string;
  basename: string;
}

export interface VaultPathLookup {
  getAbstractFileByPath(path: string): unknown;
}

export const DEFAULT_SUGGESTION_LIMIT = 10;
export const SEARCH_DEBOUNCE_MS = 150;

export function filterVaultSuggestions<T extends VaultSuggestionCandidate>(
  files: readonly T[],
  query: string,
  activeSourcePaths: ReadonlySet<string>,
  limit = DEFAULT_SUGGESTION_LIMIT
): T[] {
  if (!query || limit <= 0) {
    return [];
  }

  const normalizedQuery = query.toLowerCase();
  const matches: T[] = [];

  for (const file of files) {
    if (activeSourcePaths.has(file.path)) {
      continue;
    }

    if (file.basename.toLowerCase().includes(normalizedQuery)) {
      matches.push(file);
      if (matches.length >= limit) {
        break;
      }
    }
  }

  return matches;
}

export function filterNewFolderMarkdownFiles<
  TAbstract extends { path: string },
  TMarkdown extends TAbstract & { extension: string }
>(
  children: readonly TAbstract[],
  activeSourcePaths: ReadonlySet<string>,
  isFile: (child: TAbstract) => child is TMarkdown
): TMarkdown[] {
  const filesInFolder: TMarkdown[] = [];

  for (const child of children) {
    if (isFile(child) && child.extension === 'md' && !activeSourcePaths.has(child.path)) {
      filesInFolder.push(child);
    }
  }

  return filesInFolder;
}

export function isVaultPathOccupied(
  vault: VaultPathLookup,
  path: string,
  normalize: (path: string) => string = (value) => value
): boolean {
  try {
    return vault.getAbstractFileByPath(normalize(path)) !== null;
  } catch {
    return false;
  }
}

export function resolveUniqueNoteFilename(
  title: string,
  exists: (path: string) => boolean
): string {
  let filename = `${title}.md`;
  let fileExists = exists(filename);
  let count = 1;

  while (fileExists) {
    filename = `${title} (${count}).md`;
    fileExists = exists(filename);
    count++;
  }

  return filename;
}
