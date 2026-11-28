import { describe, expect, it } from 'vitest';
import { BIT_WORDS, wordsForBit } from 'main/sentient-sims/util/bitWordTable';
import gameBitNames from './fixtures/relationshipBitNames.json';

// relationshipBitNames.json is every relationship bit read from a running game with a large
// save loaded (1.129.39, 2026-11-25): the list the word table was written against.

describe('the relationship bit word table', () => {
  it('has a line for every bit the game reported', () => {
    const missing = gameBitNames.filter((bit) => wordsForBit(bit) === undefined);
    expect(missing).toEqual([]);
  });

  it('has no line for a name the game never reported', () => {
    const known = new Set(gameBitNames);
    expect(Object.keys(BIT_WORDS).filter((bit) => !known.has(bit))).toEqual([]);
  });

  it('keeps every line tidy: no stray spaces, no full stop, no raw bit name', () => {
    for (const words of Object.values(BIT_WORDS)) {
      expect(words).toBe(words.trim());
      expect(words).not.toMatch(/\.$/);
      expect(words).not.toMatch(/_/);
    }
  });

  it('finds a bit whatever its capitals, and knows nothing about a stranger', () => {
    expect(wordsForBit('ROMANTICCOMBO_SOULMATES')).toBe('your soulmate');
    expect(wordsForBit(' friendship-bff ')).toBe('your BFF');
    expect(wordsForBit('relbit_NotARealBit')).toBeUndefined();
  });

  it('a label is one person, never a plural', () => {
    expect(wordsForBit('RomanticCombo_Lovers')).toBe('your lover');
    expect(wordsForBit('RomanticCombo_AwkwardFriends')).toBe('an awkward friend');
    expect(wordsForBit('RomanticCombo_BadMatch')).toBe('a bad romantic match');
  });

  it('a good friend is called one, a person and a pet alike', () => {
    expect(wordsForBit('friendship-good_friends')).toBe('a good friend');
    expect(wordsForBit('simToPet_RelationshipBit_04_GoodFriend')).toBe('a good friend');
    expect(wordsForBit('simToPet_RelationshipBit_03_Friend')).toBe('a friend');
  });

  it('infidelity is said without saying who', () => {
    expect(wordsForBit('romantic-HasBeenUnfaithful')).toBe("there's been infidelity between you");
  });

  it('a broken engagement never reads as engaged', () => {
    expect(wordsForBit('romantic-Broken_Up_Engaged')).toBe('your ex-fiance');
    expect(wordsForBit('romantic-Engaged')).toBe('your fiance');
  });

  it('says nothing for a passing chat mood or the game bookkeeping', () => {
    const silent = gameBitNames.filter((bit) => wordsForBit(bit) === '');
    expect(silent.filter((bit) => bit.includes('SocialContext'))).toHaveLength(6);
    expect(silent).toEqual(
      expect.arrayContaining([
        'HasBeenFriends',
        'familyTrope_NotCompliant',
        'familyTrope_NotJokesters',
        'RomanticCombo_JustGoodFriends',
        'romantic-ExchangedNumbers',
      ]),
    );
    expect(silent).toHaveLength(15);
  });
});
