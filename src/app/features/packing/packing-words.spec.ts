import { describe, expect, it } from 'vitest';
import { orderReference, outcomeSentence, packedLabel, policySentence } from './packing-words';

describe('the words of the packing area', () => {
  it('tells apart two orders placed together, whose ids start alike', () => {
    expect(orderReference('0199b0c4-8b21-7c53-8e7f-4a6b8c7f3a21')).toBe('7F3A21');
    expect(orderReference('0199b0c4-8b21-7c53-8e7f-4a6b8c9c21b0')).toBe('9C21B0');
  });

  it('has a sentence of its own for each answer about substitutes', () => {
    expect(policySentence('allow')).toContain('without being asked');
    expect(policySentence('ask')).toContain('is asked before');
    expect(policySentence('refuse')).toContain('no substitutes');
  });

  it('says how a proposal ended, and shows an ending it has no words for as sent', () => {
    expect(outcomeSentence('accepted')).toContain('accepted');
    expect(outcomeSentence('declined')).toContain('declined');
    expect(outcomeSentence('expired')).toContain('did not answer');
    expect(outcomeSentence('withdrawn')).toContain('withdrawn');
    expect(outcomeSentence('unpaid')).toContain('unpaid');
  });

  it('names the unit a packed quantity is in, and none for a piece', () => {
    expect(packedLabel('KGM', 'en')).toBe('Packed, kg');
    expect(packedLabel('XYZ', 'en')).toBe('Packed, XYZ');
    expect(packedLabel('C62', 'en')).toBe('Packed');
  });
});
