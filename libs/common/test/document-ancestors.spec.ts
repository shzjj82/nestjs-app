import { effectiveIndexScope, type AncestorNode } from '../src/editor/document-ancestors';

const self = { visibility: 'public', authorId: 'child', teamId: null };

function node(partial: Partial<AncestorNode> & Pick<AncestorNode, 'id'>): AncestorNode {
  return {
    visibility: 'public',
    authorId: 'root',
    teamId: null,
    ...partial,
  };
}

describe('effectiveIndexScope', () => {
  it('keeps the document itself when no ancestor is private', () => {
    expect(effectiveIndexScope(self, [node({ id: 'parent' })])).toEqual({
      visibility: 'public',
      authorId: 'child',
      teamId: null,
    });
  });

  it('uses the nearest private ancestor, not the root', () => {
    expect(
      effectiveIndexScope(self, [
        node({ id: 'parent', visibility: 'private', authorId: 'parent-author', teamId: 'team-a' }),
        node({ id: 'root', visibility: 'private', authorId: 'root-author', teamId: 'team-b' }),
      ]),
    ).toEqual({
      visibility: 'private',
      authorId: 'parent-author',
      teamId: 'team-a',
    });
  });

  it('falls back to the document owner when the private ancestor has no author', () => {
    expect(
      effectiveIndexScope(self, [node({ id: 'parent', visibility: 'private', authorId: null })]),
    ).toEqual({
      visibility: 'private',
      authorId: 'child',
      teamId: null,
    });
  });
});
