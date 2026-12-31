import { EventEmitter } from 'node:events';
/** Внутрипроцессная шина событий, чтобы избегать циклических импортов между модулями. */
export const bus = new EventEmitter();
bus.setMaxListeners(50);
