import { bunkerGame } from './bunker.js';
import { minesGame } from './mines.js';
import { whoamiGame } from './whoami.js';
import { wordsGame } from './words.js';
export const GAME_MODULES = {
    words: wordsGame,
    whoami: whoamiGame,
    mines: minesGame,
    bunker: bunkerGame,
};
export const PLAYABLE_GAME_IDS = Object.keys(GAME_MODULES);
