export const PRESETS: number;
export const USER_PRESETS: number;
export const LEVELS: number[];
export function presetLabel(index: number): string;
export function isValidName(name: unknown): boolean;
export function switchQuestion(from: number, to: number, name: string): { factory: boolean; title: string; text: string };
