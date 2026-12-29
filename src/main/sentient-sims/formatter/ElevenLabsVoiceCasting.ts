import { SentientSim } from '../models/SentientSim';
import { bestVoicesForSim, CastableVoice } from './CastableVoice';
import { hashString } from './VoiceAssignment';

// ElevenLabs Infinity voices, the library voices ElevenLabs lists as replacements for its Default voices
export const elevenLabsVoiceCatalog: CastableVoice[] = [
  { voiceId: 'OZ0L6eISlOejga3XjDFt', name: 'Talia', gender: 'female', age: 'young', tags: ['warm', 'soft', 'gentle'] },
  { voiceId: 'WQP7cQUF5aAS6Axh5yaa', name: 'Elara', gender: 'female', age: 'young', tags: ['confident', 'formal'] },
  { voiceId: 'g7LVvkPWALzPxOQbF6OE', name: 'Jade', gender: 'female', age: 'young', tags: ['energetic', 'cheerful'] },
  { voiceId: 'BFd5oBc2DDna33pSi4Gf', name: 'Alicia', gender: 'female', age: 'middle', tags: ['formal', 'confident'] },
  {
    voiceId: 'QtY3JBOUKEB5xzrRfOKc',
    name: 'Maisie',
    gender: 'female',
    age: 'middle',
    tags: ['warm', 'cheerful', 'casual'],
  },
  { voiceId: '22N9cF8z0o7y23njdyaY', name: 'Florence', gender: 'female', age: 'middle', tags: ['calm', 'emotional'] },
  { voiceId: 'jSuBIjxMKhqIfb0wCK1F', name: 'Baxter', gender: 'male', age: 'young', tags: ['calm', 'casual'] },
  { voiceId: '10NkTYmU7tSz3Kkl3Lex', name: 'Kaelen', gender: 'male', age: 'young', tags: ['intense', 'energetic'] },
  { voiceId: 'ktkP7Nsj67dw2zcplQYt', name: 'Lawrence', gender: 'male', age: 'young', tags: ['confident', 'energetic'] },
  { voiceId: '7QN34D2r3hCNwbOYIeK0', name: 'Warren', gender: 'male', age: 'young', tags: ['casual', 'calm'] },
  { voiceId: 'gOupLcAkjEnguROwi4oS', name: 'Darian', gender: 'male', age: 'middle', tags: ['warm', 'calm'] },
  { voiceId: '6WwXjDDEMyNmFG95zycZ', name: 'Eldrin', gender: 'male', age: 'middle', tags: ['formal', 'deep'] },
  { voiceId: 'l7kNoIfnJKPg7779LI2t', name: 'Eddie', gender: 'male', age: 'middle', tags: ['warm', 'gentle'] },
  { voiceId: 'AaOhDHYJ1XLZk74lXhdE', name: 'Caleb', gender: 'male', age: 'middle', tags: ['calm', 'confident'] },
  { voiceId: '8dEUmyPMdDdK91vboYih', name: 'Sawyer', gender: 'male', age: 'middle', tags: ['deep', 'calm'] },
  { voiceId: 'fnYMz3F5gMEDGMWcH1ex', name: 'Finley', gender: 'male', age: 'middle', tags: ['formal', 'confident'] },
  { voiceId: 'FrS6cKLB1wg4WYgPa9GW', name: 'Wyatt', gender: 'male', age: 'old', tags: ['calm', 'warm'] },
];

/**
 * Casts an ElevenLabs voice for a sim based on who they are: gender is a hard filter, age
 * closeness and trait/mood-derived voice qualities are scored, and ties break deterministically
 * on the sim's name so the same character always speaks with the same voice.
 */
export function castElevenLabsVoice(sim: SentientSim): string {
  const bestVoices = bestVoicesForSim(sim, elevenLabsVoiceCatalog);
  const chosen = bestVoices[hashString(sim.name) % bestVoices.length];
  return chosen.voiceId;
}
