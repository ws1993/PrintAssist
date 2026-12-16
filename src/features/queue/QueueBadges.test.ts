import { describe, expect, it } from 'vitest';
import { getKindInfo } from './QueueBadges';

describe('getKindInfo', () => {
  it('shows Markdown as its own type instead of falling back to plain text', () => {
    const info = getKindInfo('markdown');
    expect(info.text).toBe('MD');
  });

  it('keeps plain text labelled TXT', () => {
    expect(getKindInfo('text').text).toBe('TXT');
  });
});