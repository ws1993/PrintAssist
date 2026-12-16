import { describe, expect, it } from 'vitest';
import {
  isPreviewableKind,
  previewUnsupportedReason,
  type PreviewableKind,
} from './previewSupport';
import type { SupportedDocumentKind } from './queueTypes';

describe('isPreviewableKind', () => {
  it('accepts the PDF-backed kinds the native prepare command supports', () => {
    const previewable: PreviewableKind[] = ['pdf', 'word', 'excel', 'powerpoint', 'markdown'];
    for (const kind of previewable) {
      expect(isPreviewableKind(kind)).toBe(true);
    }
  });

  it('treats Markdown as a separately paginated previewable kind', () => {
    expect(isPreviewableKind('markdown')).toBe(true);
    expect(previewUnsupportedReason('markdown')).toBeNull();
  });

  it('rejects kinds the native prepare command refuses before touching disk', () => {
    const unsupported: SupportedDocumentKind[] = ['image', 'text', 'unknown'];
    for (const kind of unsupported) {
      expect(isPreviewableKind(kind)).toBe(false);
    }
  });

  it('treats a missing kind as not previewable', () => {
    expect(isPreviewableKind(undefined)).toBe(false);
  });
});

describe('previewUnsupportedReason', () => {
  it('has no reason for previewable kinds', () => {
    for (const kind of ['pdf', 'word', 'excel', 'powerpoint', 'markdown'] as const) {
      expect(previewUnsupportedReason(kind)).toBeNull();
    }
  });

  it('names the real cause for image and text instead of a bare "not supported"', () => {
    expect(previewUnsupportedReason('image')).toContain('PDF');
    expect(previewUnsupportedReason('text')).toContain('分页');
  });

  it('still explains unknown and missing kinds', () => {
    expect(previewUnsupportedReason('unknown')).toBeTruthy();
    expect(previewUnsupportedReason(undefined)).toBeTruthy();
  });
});
