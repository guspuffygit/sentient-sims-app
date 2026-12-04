// The everyday word for who somebody is once their pronouns are known: "your sibling" becomes
// "your brother", "your spouse" becomes "your wife". The word follows the OTHER Sim, the one
// being described. Unknown pronouns, they/them and a role with no gendered word keep the
// neutral word.

// [he/him, she/her]
const GENDERED: Partial<Record<string, [string, string]>> = {
  'your spouse': ['your husband', 'your wife'],
  'your partner': ['your boyfriend', 'your girlfriend'],
  'your fiance': ['your fiance', 'your fiancee'],
  'your ex-fiance': ['your ex-fiance', 'your ex-fiancee'],
  'your late spouse': ['your late husband', 'your late wife'],

  'your sibling': ['your brother', 'your sister'],
  'your half sibling': ['your half brother', 'your half sister'],
  'your child': ['your son', 'your daughter'],
  'your parent': ['your father', 'your mother'],
  'your grandparent': ['your grandfather', 'your grandmother'],
  'your grandchild': ['your grandson', 'your granddaughter'],
  'your aunt or uncle': ['your uncle', 'your aunt'],
  'your niece or nephew': ['your nephew', 'your niece'],

  'your stepparent': ['your stepfather', 'your stepmother'],
  'your stepchild': ['your stepson', 'your stepdaughter'],
  'your stepsibling': ['your stepbrother', 'your stepsister'],
};

export function genderedWords(words: string, pronouns?: string): string {
  const pair = GENDERED[words];
  if (!pair) {
    return words;
  }
  if (pronouns === 'he/him') {
    return pair[0];
  }
  if (pronouns === 'she/her') {
    return pair[1];
  }
  return words;
}
