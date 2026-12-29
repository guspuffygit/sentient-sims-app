export type RetiredElevenLabsVoice = {
  voiceId: string;
  name: string;
  // Catalog voice that speaks in its place. Without one the id is sent as stored.
  replacedBy?: string;
};

// Voices the catalog used to cast. ElevenLabs withdrew its Default voices on December 31, 2026,
// and the older premade ids already answer as other speakers.
export const retiredElevenLabsVoices: RetiredElevenLabsVoice[] = [
  { voiceId: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' },
  { voiceId: 'AZnzlk1XvdvUeBnXmlld', name: 'Domi', replacedBy: 'WQP7cQUF5aAS6Axh5yaa' },
  { voiceId: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', replacedBy: 'OZ0L6eISlOejga3XjDFt' },
  { voiceId: 'LcfcDJNUP1GQjkzn1xUU', name: 'Emily', replacedBy: 'QtY3JBOUKEB5xzrRfOKc' },
  { voiceId: 'MF3mGyEYCl7XYWbV9V6O', name: 'Elli' },
  { voiceId: 'ThT5KcBeYPX3keUQqHPh', name: 'Dorothy' },
  { voiceId: 'XB0fDUnXU5powFXDhCwa', name: 'Charlotte' },
  { voiceId: 'Xb7hH8MSUJpSbSDYk0k2', name: 'Alice', replacedBy: 'BFd5oBc2DDna33pSi4Gf' },
  { voiceId: 'XrExE9yKIg1WjnnlVkGX', name: 'Matilda', replacedBy: 'QtY3JBOUKEB5xzrRfOKc' },
  { voiceId: 'jBpfuIE2acCO8z3wKNLl', name: 'Gigi', replacedBy: 'QtY3JBOUKEB5xzrRfOKc' },
  { voiceId: 'oWAxZDx7w5VEj9dCyTzz', name: 'Grace' },
  { voiceId: 'pFZP5JQG7iQjIQuC4Bku', name: 'Lily', replacedBy: '22N9cF8z0o7y23njdyaY' },
  { voiceId: 'pMsXgVXv3BLzUgSXRplE', name: 'Serena' },
  { voiceId: 'piTKgcLEGmPE4e6mEKli', name: 'Nicole', replacedBy: 'QtY3JBOUKEB5xzrRfOKc' },
  { voiceId: 'jsCqWAovK2LkecY7zXl4', name: 'Freya', replacedBy: 'QtY3JBOUKEB5xzrRfOKc' },
  { voiceId: 'ErXwobaYiN019PkySvjV', name: 'Antoni', replacedBy: '8dEUmyPMdDdK91vboYih' },
  { voiceId: 'GBv7mTt0atIp3Br8iCZE', name: 'Thomas' },
  { voiceId: 'IKne3meq5aSn9XLyUdCD', name: 'Charlie', replacedBy: 'jSuBIjxMKhqIfb0wCK1F' },
  { voiceId: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', replacedBy: '6WwXjDDEMyNmFG95zycZ' },
  { voiceId: 'N2lVS1w4EtoT3dr4eOWO', name: 'Callum', replacedBy: '10NkTYmU7tSz3Kkl3Lex' },
  { voiceId: 'ODq5zmih8GrVes37Dizd', name: 'Patrick', replacedBy: 'ktkP7Nsj67dw2zcplQYt' },
  { voiceId: 'SOYHLrjzK2X1ezoPC6cr', name: 'Harry', replacedBy: '10NkTYmU7tSz3Kkl3Lex' },
  { voiceId: 'TX3LPaxmHKxFdv7VOQHJ', name: 'Liam', replacedBy: 'ktkP7Nsj67dw2zcplQYt' },
  { voiceId: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh' },
  { voiceId: 'VR6AewLTigWG4xSOukaG', name: 'Arnold', replacedBy: '8dEUmyPMdDdK91vboYih' },
  { voiceId: 'ZQe5CZNOzWyzPSCn5a3c', name: 'James', replacedBy: 'fnYMz3F5gMEDGMWcH1ex' },
  { voiceId: 'Zlb1dXrM653N07WRdFW3', name: 'Joseph' },
  { voiceId: 'bVMeCyTHy58xNoL34h3p', name: 'Jeremy' },
  { voiceId: 'flq6f7yk4E4fJM5XTYuZ', name: 'Michael' },
  { voiceId: 'onwK4e9ZLuTAKqWW03F9', name: 'Daniel', replacedBy: 'fnYMz3F5gMEDGMWcH1ex' },
  { voiceId: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', replacedBy: '8dEUmyPMdDdK91vboYih' },
  { voiceId: 'pqHfZKP75CvOlQylNhV4', name: 'Bill', replacedBy: 'FrS6cKLB1wg4WYgPa9GW' },
  { voiceId: 'yoZ06aMxZJJ28mfd3POQ', name: 'Sam' },
  { voiceId: '2EiwWnXFnvU5JabPnv8n', name: 'Clyde', replacedBy: '10NkTYmU7tSz3Kkl3Lex' },
];

const retiredById = new Map(retiredElevenLabsVoices.map((voice) => [voice.voiceId, voice]));

export function retiredElevenLabsVoice(voiceId: string): RetiredElevenLabsVoice | undefined {
  return retiredById.get(voiceId);
}

// Stored pins and settings keep the id the player chose, so every speech request passes through here.
export function currentElevenLabsVoiceId(voiceId: string): string {
  return retiredById.get(voiceId)?.replacedBy ?? voiceId;
}
