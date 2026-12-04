// How one Sim stands with another, in the word table's words (util/bitWordTable), with the
// rules for which lines are said together. Used by the <KNOWN_FACTS> person line.
//
// A feeling is said only from `feelings`, the mod's list of the sentiment tracks live on the
// Sim who feels them. A sentiment bit in `bits` is never said: it sits on the Sim the feeling
// is about and can outlive the feeling.

import { wordsForBit } from './bitWordTable';
import { genderedWords } from './genderedWords';
import { friendshipWord, prettyBit, romanceWord } from './relationshipWords';

export type PairView = {
  hasMet?: boolean;
  friendship?: number;
  romance?: number;
  bits?: string[];
  // Live feelings of the Sim the line is written for, strongest first (the dossier edge's
  // `feelings`); absent from a mod older than dossier version 2
  feelings?: string[];
};

// Where the pair stands as a couple, from the facts or from the bits
export type PairStanding = 'spouse' | 'fiance' | 'partner' | 'ex-fiance' | 'divorced' | 'ex';

export type PairWords = {
  // Said before anything else about the pair
  status?: string;
  // Said right after the family word ("your brother, you joke around with each other")
  family: string[];
  words: string[];
};

const STANDING_BITS: [string, PairStanding][] = [
  ['romantic-Married', 'spouse'],
  ['romantic-Engaged', 'fiance'],
  ['romantic-Broken_Up_Engaged', 'ex-fiance'],
  ['romantic-Broken_Up', 'ex'],
];

const STANDING_WORDS: Record<PairStanding, string> = {
  'spouse': 'your spouse',
  'fiance': 'your fiance',
  'partner': 'your partner',
  'ex-fiance': 'your ex-fiance',
  'divorced': 'your ex (you divorced)',
  'ex': 'your ex',
};

const TOGETHER: PairStanding[] = ['spouse', 'fiance', 'partner'];

// When the facts and the bits disagree, the couple that is together now wins
const STANDING_ORDER: PairStanding[] = [...TOGETHER, 'ex-fiance', 'divorced', 'ex'];

// Strongest first; one of these replaces "a friend" and "a good friend"
const STRONG_LABELS = ['RomanticCombo_Soulmates', 'RomanticCombo_Lovers', 'RomanticCombo_Lovebirds'];

// Added after the friendship word
const WEAK_LABELS = [
  'RomanticCombo_RomanticInterest',
  'RomanticCombo_ItsComplicated',
  'RomanticCombo_ItsVeryAwkward',
  'RomanticCombo_ItsAwkward',
  'RomanticCombo_AwkwardFriends',
  'RomanticCombo_BadMatch',
  'RomanticCombo_EnemiesWithBenefits',
];

// Strongest first: the pair gets one friendship word. Best Friends is earned apart from the
// friendship bar, so it sits beside Good Friends on the same pair.
const FRIENDSHIP_BITS = [
  'friendship-bff_BromanticPartner',
  'friendship-bff',
  'friendship-despised',
  'friendship-disliked',
  'friendship-good_friends',
  'simToPet_RelationshipBit_04_GoodFriend',
  'friendship-friend',
  'simToPet_RelationshipBit_03_Friend',
  'petToPet_RelationshipBit_Target_IsFriendlyWith_Actor',
  'friendship-acquaintances',
  'RomanticCombo_JustFriends',
];

const FRIENDS_NOW_BITS = FRIENDSHIP_BITS.filter(
  (bit) => !['friendship-despised', 'friendship-disliked', 'friendship-acquaintances'].includes(bit),
);
const PLAIN_FRIEND_WORDS = ['a friend', 'a good friend', 'an acquaintance'];

// Strongest first: only one piece of history is said
const HISTORY_BITS = [
  'romantic-HaveDoneWooHoo_Recently',
  'romantic-HaveDoneWooHoo',
  'romantic_FirstKiss',
  'HaveBeenRomantic',
];

const ALWAYS_SAID = ['romantic-HasBeenUnfaithful', 'romantic_Target_CheatedWith_Actor'];

const LATE_SPOUSE_BIT = 'romantic_Target_IsLateSpouseOf_Actor';

// A pair has one dynamic; the first found is said
const FAMILY_DYNAMICS = [
  'familyTrope_close',
  'familyTrope_difficult',
  'familyTrope_Jokesters',
  'familyTrope_compliant_target_isAuthorityOf_actor',
  'familyTrope_compliant_target_IsSubordinateOf_actor',
  'familyTrope_loving_target_IsAuthorityOf_actor',
  'familyTrope_loving_target_isSubordinateOf_actor',
];

const FAMILY_HISTORY = [
  'familyRelationshipBitsAcquired_Sibling_NeutralRel_LowRival',
  'familyRelationshipBitsAcquired_Target_IsChildOf_Actor_HighRel_LowAuth',
  'familyRelationshipBitsAcquired_Target_IsParentOf_Actor_PoorRel_LowAuth',
];

// `pronouns` are the other Sim's: "your wife", "your fiancee"
export function standingWords(standing: PairStanding, pronouns?: string): string {
  return genderedWords(STANDING_WORDS[standing], pronouns);
}

function isFeeling(bit: string): boolean {
  return /sentiment|shorttermbits/i.test(bit);
}

// Short-term feelings said about one person; a long-term one is always said
const SHORT_TERM_FEELINGS_SAID = 2;

// Not a sentiment: a plain bit the game times out itself, so `bits` can be trusted for it.
// Counted with the short-term feelings.
const MADE_UP_BIT = 'shortTermBits_healedNegativeSentiment';

function isLongTerm(feeling: string): boolean {
  return /_LT_/i.test(feeling);
}

// The romance bar under zero
function cooledWords(romance: number): string | undefined {
  if (romance <= -40) {
    return 'the romance between you has gone sour';
  }
  return romance <= -10 ? 'the romance between you has cooled' : undefined;
}

// `other.pet`: the line is about an animal. A pet's friendship is its own bits (Friend, Good
// Friend); the people's friendship bar stays at 0 for it and would read "an acquaintance".
export function pairWords(
  pair: PairView,
  knownStanding?: PairStanding,
  pronouns?: string,
  other: { pet?: boolean } = {},
): PairWords {
  const held = new Set((pair.bits ?? []).map((bit) => bit.trim().toLowerCase()));
  const has = (bit: string) => held.has(bit.toLowerCase());
  const firstHeld = (bits: string[]) => bits.find(has);
  const said = (bit: string | undefined) => (bit ? wordsForBit(bit) || undefined : undefined);

  const fromBits = STANDING_BITS.find(([bit]) => has(bit))?.[1];
  const standing = STANDING_ORDER.find((candidate) => candidate === knownStanding || candidate === fromBits);
  const status = standing ? standingWords(standing, pronouns) : undefined;
  if (pair.hasMet === false && !standing) {
    return { family: [], words: other.pet ? [] : ['a stranger — chat to break the ice'] };
  }

  const romance = pair.romance ?? 0;
  const brokenUp = standing === 'ex' || standing === 'ex-fiance' || standing === 'divorced';
  // A break-up with the romance bar under zero leaves no label behind
  const labelsStand = !(brokenUp && romance < 0);
  const strongBit = labelsStand ? firstHeld(STRONG_LABELS) : undefined;
  const weakLabels = labelsStand ? WEAK_LABELS.filter(has).map((bit) => said(bit)) : [];
  const together = Boolean(strongBit) || (standing !== undefined && TOGETHER.includes(standing));

  const friendshipBit = firstHeld(FRIENDSHIP_BITS);
  const friendsNow = friendshipBit
    ? FRIENDS_NOW_BITS.includes(friendshipBit)
    : typeof pair.friendship === 'number' && pair.friendship >= 15;
  let friendship = said(friendshipBit) ?? (other.pet ? '' : friendshipWord(pair.friendship ?? 0));
  const lateSpouse = has(LATE_SPOUSE_BIT) ? genderedWords(said(LATE_SPOUSE_BIT) ?? '', pronouns) : undefined;
  // A strong label says more than a plain friendship word, and "an acquaintance" says nothing
  // about a spouse, a late spouse, a fiance or an ex. Best friends and bad terms are always said.
  const plain = PLAIN_FRIEND_WORDS.includes(friendship);
  if (plain && (strongBit || ((status || lateSpouse) && friendship === 'an acquaintance'))) {
    friendship = '';
  }

  const words: (string | undefined)[] = [lateSpouse, said(strongBit), friendship, ...weakLabels];

  // The romance bar's own word only where no label already says it. A status says the romance
  // is there, never that it has gone cold, so the cold lines are said beside one.
  if (!strongBit && weakLabels.length === 0) {
    words.push(status ? undefined : romanceWord(romance), cooledWords(romance));
  }

  // "Your soulmate" can read as a friendship, so a soulmate keeps the history
  const committed = standing === 'spouse' || standing === 'fiance';
  if (!committed && strongBit !== 'RomanticCombo_Lovers') {
    words.push(said(firstHeld(HISTORY_BITS)));
  }

  // The past is said only where the present disagrees with it
  if (!together) {
    words.push(said(has('lifeMilestoneBit_FellInLove') ? 'lifeMilestoneBit_FellInLove' : undefined));
    // A break-up status already says "your ex"
    words.push(said(has('HaveBeenExes') && !brokenUp ? 'HaveBeenExes' : undefined));
  }
  if (!friendsNow && has('bit_NoLongerFriends')) {
    words.push(said('bit_NoLongerFriends'));
  }
  words.push(...ALWAYS_SAID.filter(has).map((bit) => said(bit)));

  const live = pair.feelings ?? [];
  const shortTerm = [...live.filter((feeling) => !isLongTerm(feeling)), ...(has(MADE_UP_BIT) ? [MADE_UP_BIT] : [])];
  const shortTermSaid = [...new Set(shortTerm.map((feeling) => said(feeling)).filter(Boolean))];
  words.push(...live.filter(isLongTerm).map((feeling) => said(feeling)));
  words.push(...shortTermSaid.slice(0, SHORT_TERM_FEELINGS_SAID));

  // A bit the table has never seen keeps the few words it had before
  for (const bit of pair.bits ?? []) {
    if (wordsForBit(bit) === undefined && !isFeeling(bit)) {
      words.push(prettyBit(bit));
    }
  }

  const family = [said(firstHeld(FAMILY_DYNAMICS)), ...FAMILY_HISTORY.filter(has).map((bit) => said(bit))];
  const clean = (list: (string | undefined)[]) => [
    ...new Set(list.filter((line): line is string => Boolean(line) && line !== status)),
  ];
  return { status, family: clean(family), words: clean(words) };
}
