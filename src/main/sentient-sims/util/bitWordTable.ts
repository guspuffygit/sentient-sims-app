// The words a Sim is told for each relationship bit the game puts on a pair, by the bit's
// exact name. An empty string says nothing on purpose. Labels read after the other Sim's
// name ("- Tessa Vale: a good friend, your soulmate"), so a label is one person.
//
// This is only the words. When a line is said (which one wins, what the present overrides)
// is decided by the code that reads the table.

export const BIT_WORDS: Record<string, string> = {
  // Romance: status
  'romantic-Married': 'your spouse',
  'romantic-Engaged': 'your fiance',
  'romantic-Broken_Up': 'your ex',
  'romantic-Broken_Up_Engaged': 'your ex-fiance',
  'HaveBeenExes': 'your ex',
  // Said through the couple's standing ("your boyfriend"), never from the bit
  'romantic-Significant_Other': '',
  // Held by the one who lives on, about the spouse who died. The game hands a widow and a
  // widower their own bit beside it; "your late wife" already says it.
  'romantic_Target_IsLateSpouseOf_Actor': 'your late spouse',
  'romantic-Widow': '',
  'romantic-Widower': '',

  // Romance: the relationship panel's label
  'RomanticCombo_Soulmates': 'your soulmate',
  'RomanticCombo_Lovers': 'your lover',
  'RomanticCombo_Lovebirds': "you're in the early stages of dating and feel very affectionate towards them",
  'RomanticCombo_RomanticInterest': 'a romantic interest',
  'RomanticCombo_ItsComplicated': 'your relationship is complicated',
  'RomanticCombo_ItsAwkward': 'things are awkward between you',
  'RomanticCombo_ItsVeryAwkward': 'things are very awkward between you',
  'RomanticCombo_AwkwardFriends': 'an awkward friend',
  'RomanticCombo_BadMatch': 'a bad romantic match',
  'RomanticCombo_EnemiesWithBenefits': "you're deeply in love with them but you also hate each other",
  'RomanticCombo_JustFriends': 'a friend',
  'RomanticCombo_JustGoodFriends': '',
  'RomanticCombo_Acquaintances': '',
  'RomanticCombo_Disliked': '',

  // Romance: history
  'romantic-HaveDoneWooHoo_Recently': 'you slept together recently',
  'romantic-HaveDoneWooHoo': 'you have slept together',
  'romantic_FirstKiss': 'you have kissed',
  'HaveBeenRomantic': 'you have romantic history',
  'romantic-ExchangedNumbers': '',
  'lifeMilestoneBit_FellInLove': 'you were once in love',
  'romantic-HasBeenUnfaithful': "there's been infidelity between you",
  'romantic_Target_CheatedWith_Actor': 'they cheated on their partner with you',
  'TURBODRIVER:WickedWhims_SentimentBit_Sex_HadSatisfyingSex': 'you recently had amazing sex with them',
  'TURBODRIVER:WickedWhims_SentimentBit_Sex_HadUnsatisfyingSex': 'you recently had disappointing sex with them',

  // Friendship
  'friendship-bff': 'your BFF',
  'friendship-bff_BromanticPartner': 'your best bro',
  'friendship-good_friends': 'a good friend',
  'friendship-friend': 'a friend',
  'friendship-acquaintances': 'an acquaintance',
  'friendship-disliked': 'on bad terms with you',
  'friendship-despised': 'you despise each other',
  'bit_NoLongerFriends': 'you used to be friends',
  'HasBeenFriends': '',
  'relbit_GrimRework_GoodFriend': '',
  'relbit_GrimRework_Friend': '',

  // Pets
  'simToPet_RelationshipBit_04_GoodFriend': 'a good friend',
  'simToPet_RelationshipBit_03_Friend': 'a friend',
  'petToPet_RelationshipBit_Target_IsFriendlyWith_Actor': 'you get along well',

  // Family: who they are
  'family_Target_IsParentOf_Actor': 'your parent',
  'family_Target_IsSonOrDaughterOf_Actor': 'your child',
  'family_Target_IsBrotherSisterOf_Actor': 'your sibling',
  'family_Target_IsHalfsiblingOf_Actor': 'your half sibling',
  'family_Target_IsGrandparentOf_Actor': 'your grandparent',

  // Family: how it is between them
  'familyTrope_close': 'you are close as family',
  'familyTrope_difficult': "you don't get along very well",
  'familyTrope_Jokesters': 'you joke around with each other',
  'familyTrope_compliant_target_isAuthorityOf_actor': 'they are strict with you',
  'familyTrope_compliant_target_IsSubordinateOf_actor': 'you are strict with them',
  'familyTrope_loving_target_IsAuthorityOf_actor': 'they support you',
  'familyTrope_loving_target_isSubordinateOf_actor': 'you are supportive of them',
  'familyTrope_NotCompliant': '',
  'familyTrope_NotJokesters': '',
  'familyRelationshipBitsAcquired_Sibling_NeutralRel_LowRival': 'you got along well as kids',
  'familyRelationshipBitsAcquired_Target_IsChildOf_Actor_HighRel_LowAuth': 'you gave them a happy childhood',
  'familyRelationshipBitsAcquired_Target_IsParentOf_Actor_PoorRel_LowAuth':
    'they were a terrible parent and did not raise you well',

  // Feelings: long-term
  'sentimentBit_Actor_CloseTo_Target_LT_generic': 'you feel close to them',
  'sentimentBit_Actor_AdoringTo_Target_LT_lifesaver': 'they once saved your life',
  'sentimentBit_Actor_GuiltyAt_Target_LT_MountainClimb_Act2_Cancellation':
    'you feel guilty for cancelling a mountain climb on them',
  'sentimentBit_Actor_BitterAt_Target_LT_MountainClimb_Act2_Cancellation':
    'you feel bitter towards them because they cancelled a mountain climb',

  // Feelings: short-term, warm
  'sentimentBit_Actor_CloseTo_Target_ST_generic': 'you have felt close to them lately',
  'sentimentBit_Actor_CloseTo_Target_ST_qualityTime': 'you feel close after spending quality time together',
  'sentimentBit_Actor_CloseTo_Target_ST_GroupCooking_CookingTogether': 'you feel close after cooking together',
  'sentimentBit_Actor_CloseTo_Target_ST_MoveIn_FromMovingIn': 'you feel close after they moved in with you',
  'sentimentBit_Actor_CloseTo_Target_ST_onsen': 'you feel close after a recent hot spring visit together',
  'sentimentBit_Actor_CloseTo_Target_ST_nearDeath': 'trauma-bonded after surviving a near-death experience together',
  'sentimentBit_Actor_CloseTo_Target_ST_adoption': 'you adopted them recently and are very excited about it',
  'sentimentBit_Actor_AdoringTo_Target_ST_generic': 'you adore them lately',
  'sentimentBit_Actor_AdoringTo_Target_ST_impressed': 'they impressed you recently',
  'sentimentBit_Actor_AdoringTo_Target_ST_infantPreferredSim': 'they are your favorite person',
  'sentimentBit_Actor_AdoringTo_Target_ST_newborn': 'your newborn, whom you adore',
  'sentimentBit_Actor_AdoringTo_Target_ST_consoleDeath': 'they comforted you after a death',
  'sentimentBit_Actor_MotivatedBy_Target_ST_FriendlyAdvice': 'their advice motivated you recently',
  'sentimentBit_Actor_MotivatedBy_Target_ST_EpicallyInspired': 'they inspired you recently',
  'sentimentBit_Actor_EnamoredBy_Target_ST_generic': 'your crush',
  'SentimentBit_Actor_EnamoredBy_Target_ST_lifestylesShared': 'they are a kindred spirit',
  'SentimentBit_Actor_EnamoredBy_Target_ST_opposites': 'you love them deeply even though you are very different people',
  'shortTermBits_healedNegativeSentiment': 'you recently made up after a rough patch',

  // Feelings: short-term, sore
  'sentimentBit_Actor_HurtBy_Target_ST_generic': 'they hurt you recently',
  'sentimentBit_Actor_HurtBy_Target_ST_lifestyleNetworker': 'they hurt your feelings recently',
  'sentimentBit_Actor_FuriousAt_Target_ST_generic': 'you are furious at them right now',
  'sentimentBit_Actor_FuriousAt_Target_ST_FeyFoe': 'you are furious at them right now',
  'sentimentBit_Actor_BitterAt_Target_ST_fight': 'you are bitter after a recent fight with them',
  'sentimentBit_Actor_GuiltyAt_Target_ST_badParty': 'you feel ashamed of a terrible party you put them through',

  // A conversation's passing tone, not how two Sims stand
  'relbit_SocialContext_Awkwardness_Casual': '',
  'relbit_SocialContext_Awkwardness_Awkward': '',
  'relbit_SocialContext_Awkwardness_VeryAwkward': '',
  'relbit_SocialContext_Friendship_Friendly': '',
  'relbit_SocialContext_Friendship_Distasteful': '',
  'relbit_SocialContext_Friendship_Offensive': '',
};

const BY_LOWERED_NAME = new Map(Object.entries(BIT_WORDS).map(([bit, words]) => [bit.toLowerCase(), words]));

/**
 * The table's words for a bit: '' for one that says nothing on purpose, undefined for a bit
 * the table does not know.
 */
export function wordsForBit(bit: string): string | undefined {
  return BY_LOWERED_NAME.get(bit.trim().toLowerCase());
}
