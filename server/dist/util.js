import { randomBytes } from 'node:crypto';
export const now = () => Date.now();
export const uid = (prefix = '') => prefix + randomBytes(9).toString('hex');
// Чистые утилиты без Node-зависимостей лежат в pure.ts: их использует и офлайн-режим клиента.
export * from './pure.js';
