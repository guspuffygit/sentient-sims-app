// Turns fact rows into the <KNOWN_FACTS> block. Pure: no database, no context, so the
// wording is unit-testable and the same renderer serves the tick, the scene, the ask
// decision and the reflection.
//
// The block is deliberately small. A sim who has met forty people cannot carry forty
// relationship lines into every tick, and the failure mode of a bloated facts block is
// the one F2 was written for: the user message gets truncated away. Self facts first
// (they are short and always relevant), then the people actually present or mentioned,
// then the people who matter to this sim wherever they are, then hearsay.
//
// Three things this block says that it did not before 2026-09-03, each of them a live
// battery failure (FIX-PLAN-2026-09-03.md §A):
// - ABSENCE. An empty genealogy is an answer, not a gap: a sim whose dossier records no
//   parents has no parents, and saying nothing left "do you have siblings" to be answered
//   from vibes. Absence is only stated when a dossier was actually ingested, so a sim the
//   store knows nothing about still says nothing.
// - NAMES. A sim alone in a scene had no name anywhere in its prompt, so "who do you live
//   with" was answered with the household's name ("BFF") because that was the only name
//   it had. The household line names the housemates and "People in your life" carries
//   family and closest friends whoever is present.
// - ENGLISH. "you are elder" and "you work as Culinary (level 4)" are the game's words,
//   not a person's: one sim read "adult" as "early twenties" and another turned a Culinary
//   career into mixing drinks at a bar.

import { FactPredicate } from '../pipeline/facts/predicates';
import { speciesWord } from './alsoPresent';
import {
  aspirationWords,
  attractionWords,
  businessParts,
  careerParts,
  factValueWords,
  familyBitWords,
  isChildPhase,
  preferenceKind,
} from './factWords';
import { genderedWords } from './genderedWords';
import { lifeStagePhrase, lifeStageTag } from './lifeStageWords';

// The family-bit words live with the rest of the vocabulary now; re-exported because the
// battery graders and the tests reach them through this module.
export { familyBitWords };
import { pairWords, standingWords } from './pairWords';
import type { PairStanding } from './pairWords';

export type RenderableFact = {
  predicate: string;
  objectText?: string;
  objectSimId?: string;
  source: string;
  confidence: number;
  validFromDay?: number;
};

export type RenderablePerson = {
  simId: string;
  name?: string;
  facts: RenderableFact[];
  relationship?: { hasMet?: boolean; friendship?: number; romance?: number; bits?: string[]; feelings?: string[] };
  // How to refer to them ("he/him"). The block names people but said nothing about which
  // of them is a he or a she, so a sim guessed from the name: Summer called Mackenzie
  // "she" while the game had him as male (live 2026-09-03, found by Scott).
  pronouns?: string;
  // Their life stage as the game names it (TODDLER, ELDER). Without it a toddler read five
  // baby brothers as "big" (live 2026-11-30).
  ageStage?: string;
};

export type RenderKnownFactsInput = {
  // EVERY current fact about the sim, edges included. The renderer needs the whole set to
  // measure absence: "no siblings on record" cannot be read off a list that was filtered.
  selfFacts: RenderableFact[];
  // one entry per person worth describing, already narrowed to who is here or mentioned
  people: RenderablePerson[];
  // The people in this sim's life regardless of who is present: family, partners and the
  // closest friends. Never overlaps `people` - the caller puts each person in one list.
  lifePeople?: RenderablePerson[];
  told: { text: string; saidBy?: string; confidence: number }[];
  // A name can genuinely be missing (an unmet sim mentioned by id), so the fallbacks
  // below are real - the type has to admit it or the checker calls them dead code.
  names: Record<string, string | undefined>;
  // The game's Species name (DOG, CAT, ...) for every pet among the ids above. A sim
  // with no entry is a person. The dossier never says this, so "you live with Bosun"
  // read as a person until the state report's species reached the block (2026-10-12).
  species?: Record<string, string | undefined>;
  // Pronouns of family named only in "About you" (no people section had room for them), so
  // "X is your sibling" can say brother or sister
  pronouns?: Record<string, string | undefined>;
  // Whether a dossier for this sim has been ingested. Absence lines are rendered only when
  // it has: "no parents on record" is a claim about the game's records, and a sim with no
  // dossier row has no records rather than empty ones.
  hasDossier?: boolean;
  maxChars?: number;
};

// Raised from 1000 when the block gained the absence lines and the people-in-your-life
// section: at 1000 a sim with a large family lost the section that was added to help it.
export const DEFAULT_FACTS_MAX_CHARS = 2200;

// The people section is a prompt, not a census. The caller does the picking (family, up
// to ten friends, the strongest romance); this is the ceiling. Raised from six on
// 2026-09-23: a sim with seven friends at 100 lost her romantic interest off the list.
export const MAX_LIFE_PEOPLE = 16;

// "Travis Scott, Mackenzie Scott and Ariel Scott"
function joinWords(values: string[], conjunction: 'and' | 'or'): string {
  if (values.length <= 1) {
    return values[0] ?? '';
  }
  return `${values.slice(0, -1).join(', ')} ${conjunction} ${values[values.length - 1]}`;
}

// 'a Line Cook', 'an Office Assistant'
function withArticle(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

// The game stores a career as a tuning name plus the level the diff cares about
// ('career_Adult_Culinary (level 4)'). With the level's job title (the JOB_TITLE fact, mod
// builds from 2026-10-31) the line is "you work as a Line Cook (Culinary career, level 4)".
// Without one the track is the best available - said as a career rather than as a job
// title, which is what stopped a Culinary sim from inventing a bartending job.
export function jobWords(objectText: string, title?: string): string {
  const { track, branch, level } = careerParts(objectText);
  if (track === objectText && !level) {
    // Not a career tuning name: a job the player typed ("Pub Owner at The Gnome's Arms")
    return `you work as ${track}`;
  }
  if (title) {
    const inside = [`${track} career`, branch ? `${branch} branch` : undefined, level ? `level ${level}` : undefined]
      .filter(Boolean)
      .join(', ');
    return `you work as ${withArticle(title)} (${inside})`;
  }
  const career = branch ? `the ${track} career (${branch} branch)` : `the ${track} career`;
  return level ? `you work in ${career}, level ${level}` : `you work in ${career}`;
}

// 'Vale Curios' -> 'you own a small business, Vale Curios';
// 'Chez Vale (restaurant)' -> 'you own a restaurant, Chez Vale'
export function businessWords(objectText: string): string {
  const { name, kind } = businessParts(objectText);
  return `you own a ${kind}, ${name}`;
}

type Species = Record<string, string | undefined>;

// "dog", "cat", "small dog" - or "pet" when the species is unknown
function petWord(simId: string | undefined, species: Species): string {
  return (simId && speciesWord(species[simId])) || 'pet';
}

// "you are an alien", or "you are an alien, in human form right now" for one in disguise.
// A Sim always knows what they are, whichever form they are wearing.
function occultLine(facts: RenderableFact[]): string | undefined {
  const kinds = (predicate: string) =>
    facts
      .filter((fact) => fact.predicate === predicate)
      .flatMap((fact) => (fact.objectText ?? '').split('+'))
      .map((kind) => kind.trim().toLowerCase().replace(/_/g, ' '))
      .filter((kind) => kind && kind !== 'human');
  const said = (words: string[]) => joinWords([...new Set(words)].map(withArticle), 'and');
  const form = kinds(FactPredicate.OCCULT_CURRENT);
  if (form.length > 0) {
    return `you are ${said(form)}`;
  }
  const nature = kinds(FactPredicate.OCCULT);
  if (nature.length === 0) {
    return undefined;
  }
  const inHumanForm = facts.some((fact) => fact.predicate === FactPredicate.OCCULT_CURRENT);
  return `you are ${said(nature)}${inHumanForm ? ', in human form right now' : ''}`;
}

function selfLine(
  fact: RenderableFact,
  names: Record<string, string | undefined>,
  species: Species = {},
  // The sim's JOB_TITLE fact, folded into the JOB line
  jobTitle?: string,
  pronouns: Record<string, string | undefined> = {},
): string | undefined {
  const name = (id?: string) => (id ? (names[id] ?? `sim ${id}`) : undefined);
  const role = (words: string) => genderedWords(words, fact.objectSimId ? pronouns[fact.objectSimId] : undefined);
  switch (fact.predicate) {
    case FactPredicate.NOTE:
      // The player's own words, verbatim: this is the "always know this" field
      return fact.objectText?.trim() || undefined;
    case FactPredicate.SPECIES: {
      const word = speciesWord(fact.objectText);
      return word ? `you are a ${word}` : undefined;
    }
    case FactPredicate.PET:
      return `${name(fact.objectSimId)} is your ${petWord(fact.objectSimId, species)}`;
    case FactPredicate.AGE_STAGE:
      return fact.objectText ? `you are ${lifeStagePhrase(fact.objectText)}` : undefined;
    case FactPredicate.GENDER:
      return fact.objectText ? `you are ${fact.objectText.toLowerCase()}` : undefined;
    case FactPredicate.PRONOUNS:
      return fact.objectText ? `your pronouns are ${fact.objectText}` : undefined;
    case FactPredicate.OCCULT:
    case FactPredicate.OCCULT_CURRENT:
      // One line for both, from occultLine
      return undefined;
    case FactPredicate.DEATH_TYPE:
      return `you are dead (${factValueWords(FactPredicate.DEATH_TYPE, fact.objectText ?? '')})`;
    case FactPredicate.ASPIRATION:
      return fact.objectText ? `your aspiration is ${aspirationWords(fact.objectText)}` : undefined;
    case FactPredicate.JOB:
      return fact.objectText ? jobWords(fact.objectText, jobTitle) : undefined;
    case FactPredicate.JOB_TITLE:
      // Said inside the job line, never on its own
      return undefined;
    case FactPredicate.BUSINESS:
      return fact.objectText ? businessWords(fact.objectText) : undefined;
    case FactPredicate.PARENT:
      return `${name(fact.objectSimId)} is ${role('your parent')}`;
    case FactPredicate.CHILD:
      return `${name(fact.objectSimId)} is ${role('your child')}`;
    case FactPredicate.SIBLING:
      return `${name(fact.objectSimId)} is ${role('your sibling')}`;
    case FactPredicate.GRANDPARENT:
      return `${name(fact.objectSimId)} is ${role('your grandparent')}`;
    case FactPredicate.SPOUSE: {
      const spouse = role('your spouse');
      return `${name(fact.objectSimId)} is ${spouse === 'your spouse' ? 'your husband or wife' : spouse}`;
    }
    case FactPredicate.FIANCE:
      return `you are engaged to ${name(fact.objectSimId)}`;
    case FactPredicate.STEADY:
      return `${name(fact.objectSimId)} is ${role('your partner')}`;
    case FactPredicate.EX_PARTNER:
      return `${name(fact.objectSimId)} is your ex${fact.objectText === 'divorced' ? ' (you divorced)' : ''}`;
    default:
      return undefined;
  }
}

// Household and its members are one sentence, not a name plus a silent list of ids: the
// members were rendered nowhere at all before, which is how a sim living with three named
// people answered "who do you live with" with the household's name.
function householdLine(facts: RenderableFact[], names: Record<string, string | undefined>): string | undefined {
  const household = facts.find((fact) => fact.predicate === FactPredicate.HOUSEHOLD)?.objectText;
  // Pets are housemates too, but they get their own line: listed beside the people they
  // were taken for people (Anker introduced his dog Bosun as a man, live 2026-10-12)
  const pets = new Set(facts.filter((fact) => fact.predicate === FactPredicate.PET).map((fact) => fact.objectSimId));
  const members = facts
    .filter(
      (fact) => fact.predicate === FactPredicate.HOUSEHOLD_MEMBER && fact.objectSimId && !pets.has(fact.objectSimId),
    )
    .map((fact) => names[fact.objectSimId as string] ?? `sim ${fact.objectSimId as string}`);
  if (members.length > 0) {
    return household
      ? `you live with ${joinWords(members, 'and')} (the ${household} household)`
      : `you live with ${joinWords(members, 'and')}`;
  }
  if (household) {
    // A one-sim household is a real answer, and so is a household whose members the
    // dossier could not name
    return `you live with the ${household} household`;
  }
  return undefined;
}

// "your pets: Bosun the dog and Luna the cat". One line for all of them, after the
// household line, so the people and the animals are never one list.
function petsLine(
  facts: RenderableFact[],
  names: Record<string, string | undefined>,
  species: Species,
): string | undefined {
  const pets = facts
    .filter((fact) => fact.predicate === FactPredicate.PET && fact.objectSimId)
    .map((fact) => {
      const id = fact.objectSimId as string;
      return `${names[id] ?? `sim ${id}`} the ${petWord(id, species)}`;
    });
  if (pets.length === 0) {
    return undefined;
  }
  return pets.length === 1 ? `your pet: ${pets[0]}` : `your pets: ${joinWords(pets, 'and')}`;
}

const FAMILY_ROLE_LABELS: [string, string][] = [
  [FactPredicate.PARENT, 'parents'],
  [FactPredicate.SIBLING, 'siblings'],
  [FactPredicate.CHILD, 'children'],
];

const PARTNER_PREDICATES = [FactPredicate.SPOUSE, FactPredicate.FIANCE, FactPredicate.STEADY];

// What the game records that this sim does NOT have. Only called when a dossier has been
// ingested, so every line here is "the records say no", never "we have no records".
function absenceLines(facts: RenderableFact[]): string[] {
  const lines: string[] = [];
  const has = (predicate: string) => facts.some((fact) => fact.predicate === predicate);

  const missing = FAMILY_ROLE_LABELS.filter(([predicate]) => !has(predicate)).map(([, label]) => label);
  if (missing.length > 0) {
    lines.push(`you have no ${joinWords(missing, 'or')} on record`);
  }
  if (!PARTNER_PREDICATES.some(has)) {
    lines.push('you are not married or seeing anyone');
  }
  if (!has(FactPredicate.JOB) && !has(FactPredicate.BUSINESS)) {
    // An elder with no career has retired rather than never worked, and that is the word
    // a person uses for it. A sim who owns a business is not jobless either.
    const stage = facts.find((fact) => fact.predicate === FactPredicate.AGE_STAGE)?.objectText?.toUpperCase();
    lines.push(stage === 'ELDER' ? 'you are retired' : 'you have no job');
  }
  return lines;
}

// 'trait_ChildhoodPhase_Clingy' -> 'you are going through a clingy phase';
// 'trait_ChildConfidence_High' -> 'your confidence is high'
export function phaseWords(raw: string): string {
  const confidence = /ChildConfidence_(.+)$/i.exec(raw);
  if (confidence) {
    return `your confidence is ${factValueWords(FactPredicate.PHASE, raw)
      .replace(/ Confidence$/, '')
      .toLowerCase()}`;
  }
  if (/ChildhoodPhase_/i.test(raw)) {
    return `you are going through a ${factValueWords(FactPredicate.PHASE, raw).toLowerCase()} phase`;
  }
  return factValueWords(FactPredicate.PHASE, raw);
}

// Traits, likes, dislikes and fears are lists, so they read far better collapsed into one
// line each than as one bullet per value.
function collectList(facts: RenderableFact[], predicate: string): string[] {
  return facts
    .filter((fact) => fact.predicate === predicate && fact.objectText)
    .map((fact) => factValueWords(predicate, fact.objectText as string));
}

function joinList(values: string[], limit = 6): string {
  const kept = values.slice(0, limit);
  const suffix = values.length > limit ? ', ...' : '';
  return kept.join(', ') + suffix;
}

// The facts that say where a couple stands; the status says them, so no role line does
const STANDING_PREDICATES: string[] = [
  FactPredicate.SPOUSE,
  FactPredicate.FIANCE,
  FactPredicate.STEADY,
  FactPredicate.EX_PARTNER,
];

// The game hands a couple's bit over as the "family" bit of the pair
const FAMILY_BIT_STANDING: Partial<Record<string, PairStanding>> = {
  'romantic-married': 'spouse',
  'romantic-engaged': 'fiance',
  'romantic-significant_other': 'partner',
  'romantic-divorced': 'divorced',
};

function standingOf(facts: RenderableFact[], familyBit?: string): PairStanding | undefined {
  const has = (predicate: string) => facts.some((fact) => fact.predicate === predicate);
  if (has(FactPredicate.SPOUSE)) {
    return 'spouse';
  }
  if (has(FactPredicate.FIANCE)) {
    return 'fiance';
  }
  if (has(FactPredicate.STEADY)) {
    return 'partner';
  }
  const fromFamilyBit = familyBit ? FAMILY_BIT_STANDING[familyBit.toLowerCase()] : undefined;
  if (fromFamilyBit) {
    return fromFamilyBit;
  }
  const ex = facts.find((fact) => fact.predicate === FactPredicate.EX_PARTNER);
  if (ex) {
    return ex.objectText === 'divorced' ? 'divorced' : 'ex';
  }
  return undefined;
}

function personLine(
  person: RenderablePerson,
  names: Record<string, string | undefined>,
  species: Species = {},
): string | undefined {
  const name = person.name ?? names[person.simId] ?? `sim ${person.simId}`;
  const parts: string[] = [];
  const isPet = person.facts.some((fact) => fact.predicate === FactPredicate.PET);
  // The family bit is the precise word ("their child"), so it beats the score band
  const familyBit = person.facts.find((fact) => fact.predicate === FactPredicate.FAMILY_BIT)?.objectText;
  // A couple's standing is said once, first, in the word table's words
  const standing = standingOf(person.facts, familyBit);
  const animal = speciesWord(species[person.simId]);
  const pair = person.relationship
    ? pairWords(person.relationship, standing, person.pronouns, { pet: isPet || Boolean(animal) })
    : undefined;
  const status = pair?.status ?? (standing ? standingWords(standing, person.pronouns) : undefined);
  if (status) {
    parts.push(status);
  }
  // With pronouns known the role gets its everyday word ("your brother"), which also
  // makes the generic id-list line ("your sibling") redundant
  const familyWords =
    familyBit && !FAMILY_BIT_STANDING[familyBit.toLowerCase()]
      ? genderedWords(familyBitWords(familyBit).replace('their ', 'your '), person.pronouns)
      : undefined;
  // The family bit's own word wins: a half brother also carries the plain sibling fact
  const plainFamilyWords = familyWords?.replace('your half ', 'your ');
  if (familyWords) {
    parts.push(familyWords);
  }
  parts.push(...(pair?.family ?? []));
  for (const fact of person.facts) {
    if (STANDING_PREDICATES.includes(fact.predicate)) {
      continue;
    }
    const line = selfLine(fact, names, species, undefined, { [person.simId]: person.pronouns });
    // reuse the self wording but from the other direction: "X is your father"
    if (line && line.includes('your') && fact.predicate !== FactPredicate.FAMILY_BIT) {
      const role = line.replace(`${name} is `, '').replace('you are engaged to ', 'engaged to ');
      if (role !== line && role !== familyWords && role !== plainFamilyWords) {
        parts.push(role);
      }
    }
  }
  // "your dog" already says the dog lives here
  if (!isPet && person.facts.some((fact) => fact.predicate === FactPredicate.HOUSEHOLD_MEMBER)) {
    parts.push('you live together');
  }
  parts.push(...(pair?.words ?? []));
  const unique = [...new Set(parts.filter(Boolean))];
  if (unique.length === 0) {
    return undefined;
  }
  // Pronouns ride with the name rather than in the list of relationship words: they are
  // how to SAY the name, not a fact about the relationship. So does the species: "Bosun
  // (dog, he/him)" is what keeps a pet from being written as a man. A person's life stage
  // rides there too: "Emma Vale (she/her, toddler)".
  const stage = animal || isPet ? undefined : lifeStageTag(person.ageStage);
  const tags = [animal, person.pronouns, stage].filter(Boolean);
  const label = tags.length > 0 ? `${name} (${tags.join(', ')})` : name;
  return `- ${label}: ${unique.join(', ')}`;
}

export function renderKnownFacts(input: RenderKnownFactsInput): string {
  const lines: string[] = [];
  const lifePeople = (input.lifePeople ?? []).slice(0, MAX_LIFE_PEOPLE);
  // Anyone described in a people section is not also described as a bare self edge: the
  // section line says "your child, a good friend", the self line would say it again
  const describedElsewhere = new Set([...input.people, ...lifePeople].map((person) => person.simId));

  const species = input.species ?? {};
  const selfLines: string[] = [];
  const notes: string[] = [];
  const jobTitle = input.selfFacts.find((fact) => fact.predicate === FactPredicate.JOB_TITLE)?.objectText;
  let occult = occultLine(input.selfFacts);
  for (const fact of input.selfFacts) {
    if (fact.objectSimId && describedElsewhere.has(fact.objectSimId)) {
      continue;
    }
    // Pets are the pets line, whoever else describes them; notes go after the household
    if (fact.predicate === FactPredicate.PET) {
      continue;
    }
    if (fact.predicate === FactPredicate.OCCULT || fact.predicate === FactPredicate.OCCULT_CURRENT) {
      if (occult) {
        selfLines.push(occult);
        occult = undefined;
      }
      continue;
    }
    const line = selfLine(fact, input.names, species, jobTitle, input.pronouns);
    if (!line) {
      continue;
    }
    if (fact.predicate === FactPredicate.NOTE) {
      notes.push(line);
    } else {
      selfLines.push(line);
    }
  }
  // Where they live comes first: it is the most basic thing a sim knows about themselves
  const home = input.selfFacts.find((fact) => fact.predicate === FactPredicate.HOME)?.objectText;
  if (home) {
    selfLines.unshift(`your home is ${home}`);
  }
  const household = householdLine(input.selfFacts, input.names);
  if (household) {
    selfLines.push(household);
  }
  const pets = petsLine(input.selfFacts, input.names, species);
  if (pets) {
    selfLines.push(pets);
  }
  // What the player wrote for this sim to always know, in the player's words, right
  // after who they live with: that is where "Bosun is your dog" belongs.
  selfLines.push(...notes);
  if (input.hasDossier) {
    selfLines.push(...absenceLines(input.selfFacts));
  }
  // Reward traits ride with the personality: Business Savvy is as much who Alex is as
  // Materialistic. A child's phase is its own line because it is what they are going
  // through now, not who they are.
  const phaseFacts = input.selfFacts.filter((fact) => fact.predicate === FactPredicate.PHASE && fact.objectText);
  const personality = [
    ...collectList(input.selfFacts, FactPredicate.TRAIT),
    ...collectList(input.selfFacts, FactPredicate.REWARD_TRAIT),
    // A grown sim's "phase" (WickedWhims' Hypofertile) is a trait, not something passing
    ...phaseFacts
      .filter((fact) => !isChildPhase(fact.objectText as string))
      .map((fact) => factValueWords(FactPredicate.PHASE, fact.objectText as string)),
  ];
  if (personality.length > 0) {
    selfLines.push(`your personality: ${joinList(personality, 10)}`);
  }
  const phases = phaseFacts
    .filter((fact) => isChildPhase(fact.objectText as string))
    .map((fact) => phaseWords(fact.objectText as string));
  if (phases.length > 0) {
    selfLines.push(`right now: ${joinList(phases)}`);
  }
  const fears = collectList(input.selfFacts, FactPredicate.FEAR);
  if (fears.length > 0) {
    selfLines.push(`you are afraid of: ${joinList(fears)}`);
  }
  // Skills, highest first. Never rendered before 2026-10-13; a sim with Charisma 9 and
  // Cooking 1 should know which is which.
  const skills = input.selfFacts
    .filter((fact) => fact.predicate === FactPredicate.SKILL && fact.objectText)
    .map((fact) => ({
      text: factValueWords(FactPredicate.SKILL, fact.objectText as string),
      level: Number(/\(level (\d+)\)/.exec(fact.objectText as string)?.[1] ?? 0),
    }))
    .sort((a, b) => b.level - a.level)
    .map((skill) => skill.text);
  if (skills.length > 0) {
    selfLines.push(`your skills: ${joinList(skills, 8)}`);
  }
  // Likes and dislikes split from turn-ons and turn-offs: the store files Lovestruck
  // attraction under the same predicates, and "you like: Cooking, Broke (turn-on)" read
  // as if the sim liked being broke.
  const preferences: Record<string, string[]> = { 'likes': [], 'dislikes': [], 'turn-on': [], 'turn-off': [] };
  for (const fact of input.selfFacts) {
    if ((fact.predicate === FactPredicate.LIKES || fact.predicate === FactPredicate.DISLIKES) && fact.objectText) {
      const kind = preferenceKind(fact.objectText, fact.predicate === FactPredicate.LIKES ? 'likes' : 'dislikes');
      const isAttraction = kind === 'turn-on' || kind === 'turn-off';
      preferences[kind].push(
        isAttraction ? attractionWords(fact.objectText) : factValueWords(fact.predicate, fact.objectText),
      );
    }
  }
  for (const [kind, label] of [
    ['likes', 'you like'],
    ['dislikes', 'you dislike'],
    ['turn-on', 'your turn-ons'],
    ['turn-off', 'your turn-offs'],
  ] as const) {
    if (preferences[kind].length > 0) {
      selfLines.push(`${label}: ${joinList(preferences[kind])}`);
    }
  }
  if (selfLines.length > 0) {
    lines.push('About you:');
    lines.push(...selfLines.map((line) => `- ${line}`));
  }

  const peopleLines = input.people
    .map((person) => personLine(person, input.names, species))
    .filter((line): line is string => Boolean(line));
  if (peopleLines.length > 0) {
    lines.push('About people here or mentioned:');
    lines.push(...peopleLines);
  }

  const lifeLines = lifePeople
    .map((person) => personLine(person, input.names, species))
    .filter((line): line is string => Boolean(line));
  if (lifeLines.length > 0) {
    lines.push('People in your life:');
    lines.push(...lifeLines);
  }

  if (input.told.length > 0) {
    lines.push('Recently learned (may not be true):');
    for (const item of input.told) {
      const attribution = item.saidBy ? ` (said by ${item.saidBy})` : '';
      lines.push(`- ${item.text}${attribution}`);
    }
  }

  if (lines.length === 0) {
    return '';
  }

  // The lines are in priority order: self facts first, hearsay last. A line that does not
  // fit is left out alone and the shorter ones after it still get in. A heading is paid for
  // and written with the first of its lines that fits, so no section is left empty.
  const maxChars = input.maxChars ?? DEFAULT_FACTS_MAX_CHARS;
  const kept: string[] = [];
  let used = 0;
  let heading: string | undefined;
  for (const line of lines) {
    if (!line.startsWith('- ')) {
      heading = line;
      continue;
    }
    const cost = line.length + 1 + (heading ? heading.length + 1 : 0);
    if (used + cost > maxChars) {
      continue;
    }
    if (heading) {
      kept.push(heading);
      heading = undefined;
    }
    kept.push(line);
    used += cost;
  }
  if (kept.length === 0) {
    return '';
  }
  return `<KNOWN_FACTS>\n${kept.join('\n')}\n</KNOWN_FACTS>`;
}
