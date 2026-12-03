import { describe, expect, it } from 'vitest';
import { genderedWords } from 'main/sentient-sims/util/genderedWords';
import { pairWords } from 'main/sentient-sims/util/pairWords';
import { FactPredicate } from 'main/sentient-sims/pipeline/facts/predicates';
import { renderKnownFacts } from 'main/sentient-sims/util/renderKnownFacts';

const said = (bits: string[], scores: { friendship?: number; romance?: number } = {}) => {
  const { status, family, words } = pairWords({ hasMet: true, ...scores, bits });
  return [status, ...family, ...words].filter(Boolean);
};

describe('how a pair stands, from the word table', () => {
  it('status comes first and a spouse is not called an acquaintance', () => {
    // Milo Calder about Tessa Vale, the bits the app held on 2026-11-28
    const bits = [
      'HasBeenFriends',
      'HaveBeenRomantic',
      'RomanticCombo_EnemiesWithBenefits',
      'SentimentBit_Actor_EnamoredBy_Target_ST_lifestylesShared',
      'TURBODRIVER:WickedWhims_SentimentBit_Sex_HadSatisfyingSex',
      'bit_NoLongerFriends',
      'familyTrope_close',
      'friendship-acquaintances',
    ];
    const pair = pairWords({ hasMet: true, friendship: 5, romance: 60, bits }, 'spouse');
    expect(pair.status).toBe('your spouse');
    expect(pair.family).toEqual(['you are close as family']);
    expect(pair.words).toEqual([
      "you're deeply in love with them but you also hate each other",
      'you used to be friends',
    ]);
  });

  it('a strong label replaces a plain friendship word and keeps a best friend', () => {
    const soulmates = ['RomanticCombo_Soulmates', 'HaveBeenRomantic', 'bit_NoLongerFriends', 'HasBeenFriends'];
    expect(said([...soulmates, 'friendship-good_friends'])).toEqual(['your soulmate', 'you have romantic history']);
    // "your soulmate, your BFF" alone read as just friends
    expect(said([...soulmates, 'friendship-good_friends', 'friendship-bff'])).toEqual([
      'your soulmate',
      'your BFF',
      'you have romantic history',
    ]);
    expect(said(['RomanticCombo_Lovebirds', 'friendship-friend', 'romantic_FirstKiss'])).toEqual([
      "you're in the early stages of dating and feel very affectionate towards them",
      'you have kissed',
    ]);
  });

  it('gives one friendship word, the strongest, and the bit beats the score', () => {
    expect(said(['friendship-good_friends', 'RomanticCombo_JustGoodFriends'], { friendship: 20 })).toEqual([
      'a good friend',
    ]);
    expect(said(['friendship-good_friends', 'friendship-bff_BromanticPartner'])).toEqual(['your best bro']);
    expect(said(['friendship-friend', 'RomanticCombo_JustFriends'])).toEqual(['a friend']);
    expect(said(['friendship-despised'], { friendship: -90 })).toEqual(['you despise each other']);
    expect(said(['simToPet_RelationshipBit_04_GoodFriend'])).toEqual(['a good friend']);
  });

  it('falls back to the scores for a pair with no bit to go by', () => {
    expect(said([], { friendship: 60 })).toEqual(['a good friend']);
    expect(said([], { friendship: 60, romance: 45 })).toEqual(['a good friend', 'romantic']);
    expect(said(['RomanticCombo_RomanticInterest'], { friendship: 20, romance: 45 })).toEqual([
      'a friend',
      'a romantic interest',
    ]);
  });

  it('says a late husband or wife, and leaves widow and widower to it', () => {
    // Desmond Calloway about Margo, read from the running game on 2026-12-02
    const bits = ['romantic_Target_IsLateSpouseOf_Actor', 'romantic-Widower', 'friendship-acquaintances'];
    const about = (pronouns?: string) => pairWords({ hasMet: true, friendship: 5, bits }, undefined, pronouns).words;
    expect(about('she/her')).toEqual(['your late wife']);
    expect(about('he/him')).toEqual(['your late husband']);
    expect(about()).toEqual(['your late spouse']);
    expect(said(['romantic-Widow', 'friendship-friend'])).toEqual(['a friend']);

    // Both ghosts and engaged again: the fiancee comes first
    const engaged = pairWords(
      { hasMet: true, friendship: 90, romance: 90, bits: [...bits, 'romantic-Engaged'] },
      undefined,
      'she/her',
    );
    expect(engaged.status).toBe('your fiancee');
    expect(engaged.words[0]).toBe('your late wife');
  });

  // A romance bar under zero
  it('says when the romance has cooled or gone sour, also beside an ex or a spouse', () => {
    expect(said([], { friendship: 20, romance: -9 })).toEqual(['a friend']);
    expect(said([], { friendship: 20, romance: -10 })).toEqual(['a friend', 'the romance between you has cooled']);
    expect(said([], { friendship: 20, romance: -39 })).toEqual(['a friend', 'the romance between you has cooled']);
    expect(said([], { friendship: 20, romance: -40 })).toEqual(['a friend', 'the romance between you has gone sour']);
    // Elliot Chatman about Lillie, 2026-12-01: divorced, romance -100
    const divorced = pairWords({ hasMet: true, friendship: 20, romance: -100, bits: ['HaveBeenRomantic'] }, 'divorced');
    expect(divorced.status).toBe('your ex (you divorced)');
    expect(divorced.words).toContain('the romance between you has gone sour');
    const married = pairWords({ hasMet: true, friendship: 60, romance: -20, bits: ['romantic-Married'] });
    expect(married.words).toContain('the romance between you has cooled');
  });

  it('leaves a cold romance to the game label when the pair has one', () => {
    expect(said(['RomanticCombo_ItsComplicated'], { friendship: 20, romance: -50 })).not.toContain(
      'the romance between you has gone sour',
    );
    expect(said(['RomanticCombo_Soulmates'], { romance: -15 })).toEqual(['your soulmate']);
  });

  it('says only the strongest piece of history, and none for a spouse, fiance or lover', () => {
    const history = ['HaveBeenRomantic', 'romantic_FirstKiss', 'romantic-HaveDoneWooHoo'];
    expect(said(history, { friendship: 20 })).toEqual(['a friend', 'you have slept together']);
    expect(said([...history, 'romantic-HaveDoneWooHoo_Recently'], { friendship: 20 })).toEqual([
      'a friend',
      'you slept together recently',
    ]);
    expect(said(['HaveBeenRomantic', 'romantic-ExchangedNumbers'], { friendship: 20 })).toEqual([
      'a friend',
      'you have romantic history',
    ]);
    expect(said([...history, 'romantic-Married'], { friendship: 60 })).toEqual(['your spouse', 'a good friend']);
    expect(said([...history, 'romantic-Engaged'], { friendship: 60 })).toEqual(['your fiance', 'a good friend']);
    expect(said([...history, 'RomanticCombo_Lovers'])).toEqual(['your lover']);
    expect(said([...history, 'RomanticCombo_Soulmates'])).toEqual(['your soulmate', 'you have slept together']);
  });

  it('says the past only where the present disagrees', () => {
    const past = ['lifeMilestoneBit_FellInLove', 'HaveBeenExes', 'bit_NoLongerFriends'];
    expect(said(past, { friendship: 5 })).toEqual([
      'an acquaintance',
      'you were once in love',
      'your ex',
      'you used to be friends',
    ]);
    expect(said([...past, 'RomanticCombo_Soulmates', 'friendship-friend'])).toEqual(['your soulmate']);
    expect(said([...past, 'romantic-Married', 'friendship-good_friends'])).toEqual(['your spouse', 'a good friend']);
  });

  it('says "your ex" once when the pair has broken up', () => {
    const divorced = pairWords({ hasMet: true, friendship: 20, bits: ['HaveBeenExes'] }, 'divorced', 'she/her');
    expect(divorced.status).toBe('your ex (you divorced)');
    expect(divorced.words).not.toContain('your ex');
    const exFiance = pairWords({ hasMet: true, friendship: 20, bits: ['romantic-Broken_Up_Engaged', 'HaveBeenExes'] });
    expect(exFiance.status).toBe('your ex-fiance');
    expect(exFiance.words).not.toContain('your ex');
  });

  it('a break-up with the romance under zero leaves no romance label', () => {
    const bits = ['romantic-Broken_Up', 'RomanticCombo_ItsComplicated', 'friendship-friend', 'HaveBeenRomantic'];
    expect(said(bits, { romance: -20 })).toEqual([
      'your ex',
      'a friend',
      'the romance between you has cooled',
      'you have romantic history',
    ]);
    expect(said(bits, { romance: 15 })).toEqual([
      'your ex',
      'a friend',
      'your relationship is complicated',
      'you have romantic history',
    ]);
    expect(said(['romantic-Broken_Up_Engaged', 'friendship-acquaintances'])).toEqual(['your ex-fiance']);
  });

  it('says infidelity without saying who, and a cheated-with bit as it stands', () => {
    expect(said(['romantic-HasBeenUnfaithful', 'romantic-Married', 'friendship-friend'])).toEqual([
      'your spouse',
      'a friend',
      "there's been infidelity between you",
    ]);
    expect(said(['romantic_Target_CheatedWith_Actor'], { friendship: 20 })).toEqual([
      'a friend',
      'they cheated on their partner with you',
    ]);
  });

  it('says no feeling from a sticker and no passing chat mood', () => {
    const bits = [
      'sentimentBit_Actor_AdoringTo_Target_ST_generic',
      'sentimentBit_Actor_FuriousAt_Target_ST_generic',
      'relbit_SocialContext_Awkwardness_Awkward',
      'friendship-friend',
    ];
    expect(said(bits)).toEqual(['a friend']);
  });

  it('says the live feelings: a long-term one always, the two strongest short-term ones', () => {
    const feelings = [
      'sentimentBit_Actor_AdoringTo_Target_ST_generic',
      'sentimentBit_Actor_HurtBy_Target_ST_generic',
      'sentimentBit_Actor_CloseTo_Target_ST_qualityTime',
      'sentimentBit_Actor_CloseTo_Target_LT_generic',
    ];
    expect(pairWords({ hasMet: true, bits: ['friendship-bff'], feelings }, 'spouse')).toEqual({
      status: 'your spouse',
      family: [],
      words: ['your BFF', 'you feel close to them', 'you adore them lately', 'they hurt you recently'],
    });
  });

  it('two feelings with the same words are one, and a feeling the table has never seen is skipped', () => {
    const feelings = [
      'sentimentBit_Actor_FuriousAt_Target_ST_generic',
      'sentimentBit_Actor_FuriousAt_Target_ST_FeyFoe',
      'sentimentTrack_Actor_Something_Target_ST_new',
      'sentimentBit_Actor_BitterAt_Target_ST_fight',
    ];
    expect(pairWords({ hasMet: true, bits: ['friendship-friend'], feelings }).words).toEqual([
      'a friend',
      'you are furious at them right now',
      'you are bitter after a recent fight with them',
    ]);
  });

  it('making up after a rough patch is a timed sticker: said from the bits, after the live feelings', () => {
    const bits = ['friendship-friend', 'shortTermBits_healedNegativeSentiment'];
    expect(pairWords({ hasMet: true, bits }).words).toEqual(['a friend', 'you recently made up after a rough patch']);
    const feelings = ['sentimentBit_Actor_AdoringTo_Target_ST_generic'];
    expect(pairWords({ hasMet: true, bits, feelings }).words).toEqual([
      'a friend',
      'you adore them lately',
      'you recently made up after a rough patch',
    ]);
  });

  it('a stranger has no feelings said', () => {
    const feelings = ['sentimentBit_Actor_AdoringTo_Target_ST_generic'];
    expect(pairWords({ hasMet: false, feelings }).words).toEqual(['a stranger — chat to break the ice']);
  });

  it('a bit the table has never seen keeps the word it had', () => {
    expect(said(['relbit_ArchEnemies', 'friendship-disliked'])).toEqual(['on bad terms with you', 'enemies']);
    expect(said(['romantic-SomethingNew', 'sentimentBit_Actor_New_Target_ST_awkward'], { friendship: 20 })).toEqual([
      'a friend',
    ]);
  });

  it('the facts and the bits agree on one status, and together now wins', () => {
    expect(pairWords({ hasMet: true, bits: ['romantic-Broken_Up'] }, 'spouse').status).toBe('your spouse');
    expect(pairWords({ hasMet: true, bits: ['romantic-Married'] }, 'ex').status).toBe('your spouse');
    expect(pairWords({ hasMet: true, bits: ['romantic-Broken_Up_Engaged'] }, 'ex').status).toBe('your ex-fiance');
    expect(pairWords({ hasMet: true, bits: [] }, 'divorced').status).toBe('your ex (you divorced)');
  });

  it('a stranger is still a stranger', () => {
    expect(pairWords({ hasMet: false }).words).toEqual(['a stranger — chat to break the ice']);
  });
});

describe('a person line in <KNOWN_FACTS>', () => {
  const edge = (predicate: string, objectText?: string) => ({
    predicate,
    objectText,
    objectSimId: '200',
    source: 'game',
    confidence: 1,
  });
  const line = (
    facts: ReturnType<typeof edge>[],
    relationship?: object,
    who: { pronouns?: string; ageStage?: string } = {},
  ) =>
    renderKnownFacts({
      selfFacts: [{ predicate: FactPredicate.GENDER, objectText: 'Male', source: 'game', confidence: 1 }, ...facts],
      people: [{ simId: '200', name: 'Tessa Vale', facts, relationship, ...who }],
      told: [],
      names: { '200': 'Tessa Vale' },
    })
      .split('\n')
      .find((row) => row.startsWith('- Tessa Vale'));

  it('says a spouse once, first, with the family dynamic after it', () => {
    const facts = [
      edge(FactPredicate.SPOUSE),
      edge(FactPredicate.FAMILY_BIT, 'romantic-Married'),
      edge(FactPredicate.HOUSEHOLD_MEMBER),
    ];
    const relationship = {
      hasMet: true,
      friendship: 5,
      romance: 60,
      bits: [
        'RomanticCombo_EnemiesWithBenefits',
        'bit_NoLongerFriends',
        'familyTrope_close',
        'friendship-acquaintances',
      ],
    };
    expect(line(facts, relationship)).toBe(
      "- Tessa Vale: your spouse, you are close as family, you live together, you're deeply in love with them but you also hate each other, you used to be friends",
    );
  });

  it('says an ex once, without "(you broke up)"', () => {
    const relationship = { hasMet: true, friendship: 28, bits: ['HaveBeenRomantic', 'romantic-Broken_Up'] };
    expect(line([edge(FactPredicate.EX_PARTNER, 'broke up')], relationship)).toBe(
      '- Tessa Vale: your ex, a friend, you have romantic history',
    );
  });

  it('ends the line with what the Sim feels right now', () => {
    const relationship = {
      hasMet: true,
      friendship: 80,
      romance: 70,
      bits: ['friendship-bff'],
      feelings: ['sentimentBit_Actor_AdoringTo_Target_ST_generic'],
    };
    expect(line([edge(FactPredicate.SPOUSE)], relationship)).toBe(
      '- Tessa Vale: your spouse, your BFF, you adore them lately',
    );
  });

  it('says wife or husband by the other Sim, and spouse when that is unknown', () => {
    const married = [edge(FactPredicate.SPOUSE), edge(FactPredicate.FAMILY_BIT, 'romantic-Married')];
    expect(line(married, undefined, { pronouns: 'she/her' })).toBe('- Tessa Vale (she/her): your wife');
    expect(line(married, undefined, { pronouns: 'he/him' })).toBe('- Tessa Vale (he/him): your husband');
    expect(line(married, undefined, { pronouns: 'they/them' })).toBe('- Tessa Vale (they/them): your spouse');
    expect(line(married)).toBe('- Tessa Vale: your spouse');
  });

  it('says fiancee and ex-fiancee for a woman', () => {
    const she = { pronouns: 'she/her' };
    const he = { pronouns: 'he/him' };
    expect(line([edge(FactPredicate.FIANCE)], undefined, she)).toBe('- Tessa Vale (she/her): your fiancee');
    expect(line([edge(FactPredicate.FIANCE)], undefined, he)).toBe('- Tessa Vale (he/him): your fiance');
    const brokenOff = { hasMet: true, bits: ['romantic-Broken_Up_Engaged', 'friendship-acquaintances'] };
    expect(line([edge(FactPredicate.HOUSEHOLD_MEMBER)], brokenOff, she)).toBe(
      '- Tessa Vale (she/her): your ex-fiancee, you live together',
    );
  });

  it('says a half sibling once, as a half brother or half sister', () => {
    // Live through 2026-12-01 this read "your halfsibling, your sibling"
    const facts = [
      edge(FactPredicate.FAMILY_BIT, 'family_Target_IsHalfsiblingOf_Actor'),
      edge(FactPredicate.SIBLING),
      edge(FactPredicate.HOUSEHOLD_MEMBER),
    ];
    expect(line(facts, undefined, { pronouns: 'she/her' })).toBe(
      '- Tessa Vale (she/her): your half sister, you live together',
    );
    expect(line(facts, undefined, { pronouns: 'he/him' })).toBe(
      '- Tessa Vale (he/him): your half brother, you live together',
    );
    expect(line(facts)).toBe('- Tessa Vale: your half sibling, you live together');
  });

  it('says grandmother, aunt and niece, with the neutral words as the fallback', () => {
    const bit = (name: string) => [edge(FactPredicate.FAMILY_BIT, name)];
    const she = { pronouns: 'she/her' };
    const he = { pronouns: 'he/him' };
    expect(line(bit('family_Target_IsGrandparentOf_Actor'), undefined, she)).toBe(
      '- Tessa Vale (she/her): your grandmother',
    );
    expect(line(bit('family_Target_IsGrandparentOf_Actor'), undefined, he)).toBe(
      '- Tessa Vale (he/him): your grandfather',
    );
    expect(line(bit('family_Target_IsAuntUncleOf_Actor'), undefined, she)).toBe('- Tessa Vale (she/her): your aunt');
    expect(line(bit('family_Target_IsAuntUncleOf_Actor'), undefined, he)).toBe('- Tessa Vale (he/him): your uncle');
    expect(line(bit('family_Target_IsNieceNephewOf_Actor'), undefined, she)).toBe('- Tessa Vale (she/her): your niece');
    expect(line(bit('family_Target_IsAuntUncleOf_Actor'))).toBe('- Tessa Vale: your aunt or uncle');
    expect(genderedWords('your cousin', 'she/her')).toBe('your cousin');
  });

  it('says a divorced couple as an ex, from the family bit alone', () => {
    const facts = [edge(FactPredicate.FAMILY_BIT, 'romantic-Divorced'), edge(FactPredicate.HOUSEHOLD_MEMBER)];
    expect(line(facts)).toBe('- Tessa Vale: your ex (you divorced), you live together');
  });

  it("puts a person's life stage beside their name, and never a pet's", () => {
    const sister = [
      edge(FactPredicate.FAMILY_BIT, 'family_Target_IsBrotherSisterOf_Actor'),
      edge(FactPredicate.SIBLING),
    ];
    expect(line(sister, undefined, { pronouns: 'she/her', ageStage: 'TODDLER' })).toBe(
      '- Tessa Vale (she/her, toddler): your sister',
    );
    expect(line(sister, undefined, { ageStage: 'YOUNGADULT' })).toBe('- Tessa Vale (young adult): your sibling');
    expect(line(sister, undefined, { pronouns: 'he/him', ageStage: 'TEEN' })).toBe(
      '- Tessa Vale (he/him, teenager): your brother',
    );
    const pet = [edge(FactPredicate.PET)];
    expect(line(pet, { hasMet: true, friendship: 80 }, { pronouns: 'she/her', ageStage: 'CHILD' })).not.toContain(
      'child',
    );
  });

  it('says boyfriend or girlfriend by the other Sim, and partner when that is unknown', () => {
    const dating = { hasMet: true, friendship: 60, romance: 70 };
    expect(line([edge(FactPredicate.STEADY)], dating, { pronouns: 'she/her' })).toBe(
      '- Tessa Vale (she/her): your girlfriend, a good friend',
    );
    expect(line([edge(FactPredicate.STEADY)], dating, { pronouns: 'he/him' })).toBe(
      '- Tessa Vale (he/him): your boyfriend, a good friend',
    );
    expect(line([edge(FactPredicate.FAMILY_BIT, 'romantic-Significant_Other')], dating, { pronouns: 'she/her' })).toBe(
      '- Tessa Vale (she/her): your girlfriend, a good friend',
    );
    expect(line([edge(FactPredicate.STEADY)], dating, { pronouns: 'they/them' })).toBe(
      '- Tessa Vale (they/them): your partner, a good friend',
    );
  });

  it('says a fiance and a partner from the facts alone', () => {
    expect(line([edge(FactPredicate.FIANCE)])).toBe('- Tessa Vale: your fiance');
    expect(line([edge(FactPredicate.STEADY)], { hasMet: true, friendship: 60, romance: 70 })).toBe(
      '- Tessa Vale: your partner, a good friend',
    );
  });
});
